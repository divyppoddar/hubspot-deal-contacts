// Pure rules: no network, no DOM. Shared by the browser page and the tests.

export const DEFAULT_SETTINGS = {
  // Anyone at these domains is your own team. Never attached to a deal.
  internalDomains: [],
  // Partner staff. Listed in the report but held back until you approve them.
  partnerDomains: [],
  // Emails sent to more people than this are ignored (newsletters, investor updates).
  maxRecipients: 15,
};

// Calendar replies and automatic replies carry no real "who is on this deal" signal.
const IGNORED_SUBJECT = /^\s*(?:(?:re|fw|fwd)\s*:\s*)*(accepted|declined|tentative|canceled|cancelled|cancelado|cancelar|updated invitation|invitation|automatic reply|auto-?reply|autoreply|out of office)\b/i;

// System senders. Matched against the part before the @.
const SYSTEM_LOCAL_PART = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|notifications?|calendar-notification|invites?)([+._-].*)?$/i;

const EMAIL_RE = /[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;

export function extractAddresses(value) {
  if (!value) return [];
  const found = String(value).match(EMAIL_RE) || [];
  return [...new Set(found.map((a) => a.toLowerCase()))];
}

export function domainOf(address) {
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

function domainMatches(address, domains) {
  const d = domainOf(address);
  return domains.some((x) => d === x || d.endsWith('.' + x));
}

export function normaliseDomains(text) {
  return String(text || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

// "john.smith@x.com" -> { first: "John", last: "Smith" }. Only a guess.
export function guessNameFromAddress(address) {
  const local = address.split('@')[0].replace(/\d+/g, '');
  const parts = local.split(/[._-]+/).filter((p) => p.length > 1);
  if (parts.length < 2) return { first: '', last: '', guessed: true };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  return { first: cap(parts[0]), last: cap(parts[parts.length - 1]), guessed: true };
}

// HubSpot stores real display names in the email's headers JSON. Use them when present.
export function namesFromHeaders(headersJson) {
  const names = new Map();
  if (!headersJson) return names;
  let h;
  try {
    h = typeof headersJson === 'string' ? JSON.parse(headersJson) : headersJson;
  } catch {
    return names;
  }
  const add = (p) => {
    if (!p || !p.email) return;
    const first = (p.firstName || '').trim();
    const last = (p.lastName || '').trim();
    if (first || last) names.set(String(p.email).toLowerCase(), { first, last, guessed: false });
  };
  add(h.from);
  for (const key of ['to', 'cc', 'bcc']) (Array.isArray(h[key]) ? h[key] : []).forEach(add);
  return names;
}

// Accepts "123, 456", one per line, or pasted HubSpot deal links. Returns unique ids.
export function parseDealIds(text) {
  const ids = new Set();
  for (const m of String(text || '').matchAll(/0-3\/(\d+)|\b(\d{6,})\b/g)) ids.add(m[1] || m[2]);
  return [...ids];
}

export function normaliseName(first, last) {
  return `${first || ''}${last || ''}`.toLowerCase().replace(/[^a-z]/g, '');
}

/**
 * Read one deal's emails and work out who took part.
 * emails: [{ id, subject, from, to, cc, bcc, headers, timestamp }]
 */
export function analyseEmails(emails, settings) {
  const internal = settings.internalDomains;
  const people = new Map();
  const stats = {
    emails: emails.length,
    skippedCalendarOrAuto: 0,
    skippedBroadcast: 0,
    ignoredInternal: 0,
    ignoredSystem: 0,
  };

  for (const e of emails) {
    if (IGNORED_SUBJECT.test(e.subject || '')) {
      stats.skippedCalendarOrAuto++;
      continue;
    }
    const from = extractAddresses(e.from);
    const to = extractAddresses(e.to);
    const cc = extractAddresses(e.cc);
    const bcc = extractAddresses(e.bcc);
    const everyone = new Set([...from, ...to, ...cc, ...bcc]);
    if (everyone.size > settings.maxRecipients) {
      stats.skippedBroadcast++;
      continue;
    }
    const headerNames = namesFromHeaders(e.headers);

    const note = (address, role) => {
      if (domainMatches(address, internal)) {
        stats.ignoredInternal++;
        return;
      }
      if (SYSTEM_LOCAL_PART.test(address.split('@')[0])) {
        stats.ignoredSystem++;
        return;
      }
      let p = people.get(address);
      if (!p) {
        p = { email: address, wrote: 0, to: 0, cc: 0, emails: 0, lastSeen: null, name: null };
        people.set(address, p);
      }
      p[role]++;
      p.emails++;
      if (!p.name || p.name.guessed) {
        const real = headerNames.get(address);
        if (real) p.name = real;
      }
      if (e.timestamp && (!p.lastSeen || e.timestamp > p.lastSeen)) p.lastSeen = e.timestamp;
    };

    // Count each person once per email, in their strongest role.
    const seen = new Set();
    const pass = (list, role) => {
      for (const a of list) {
        if (seen.has(a)) continue;
        seen.add(a);
        note(a, role);
      }
    };
    pass(from, 'wrote');
    pass(to, 'to');
    pass([...cc, ...bcc], 'cc');
  }

  for (const p of people.values()) if (!p.name) p.name = guessNameFromAddress(p.email);
  return { people: [...people.values()], stats };
}

export const ACTIONS = {
  ATTACH: 'attach',
  CREATE: 'create-and-attach',
  ALREADY: 'already-on-deal',
  PARTNER: 'partner-hold',
  DUPLICATE: 'possible-duplicate',
};

const ORDER = [ACTIONS.ATTACH, ACTIONS.CREATE, ACTIONS.DUPLICATE, ACTIONS.PARTNER, ACTIONS.ALREADY];

/**
 * Decide what to do with each person.
 * dealContacts: [{ id, email, firstname, lastname, additionalEmails }]
 * knownContacts: Map<email, { id, firstname, lastname }>  (contacts that exist in HubSpot)
 */
export function decide(people, dealContacts, knownContacts, settings) {
  const onDealEmails = new Set();
  const onDealNames = new Map(); // normalised name -> contact
  for (const c of dealContacts) {
    if (c.email) onDealEmails.add(c.email.toLowerCase());
    for (const x of c.additionalEmails || []) onDealEmails.add(x.toLowerCase());
    const n = normaliseName(c.firstname, c.lastname);
    if (n) onDealNames.set(n, c);
  }

  const rows = people.map((p) => {
    const known = knownContacts.get(p.email);
    const nameKey = normaliseName(p.name.first, p.name.last);
    let action;
    let note = '';
    if (onDealEmails.has(p.email)) {
      action = ACTIONS.ALREADY;
    } else if (domainMatches(p.email, settings.partnerDomains)) {
      action = ACTIONS.PARTNER;
      note = 'Partner staff. Approve to attach.';
    } else if (nameKey && onDealNames.has(nameKey)) {
      action = ACTIONS.DUPLICATE;
      note = `Same name as ${onDealNames.get(nameKey).email || 'a contact'} already on this deal.`;
    } else if (known) {
      action = ACTIONS.ATTACH;
    } else {
      action = ACTIONS.CREATE;
      if (p.name.guessed) note = p.name.first ? 'Name guessed from the address.' : 'No name found.';
    }
    return {
      email: p.email,
      firstname: p.name.first,
      lastname: p.name.last,
      nameGuessed: !!p.name.guessed,
      wrote: p.wrote,
      to: p.to,
      cc: p.cc,
      emails: p.emails,
      lastSeen: p.lastSeen,
      contactId: known ? String(known.id) : null,
      action,
      note,
      // "safe" means the rules are confident. Nothing is applied until it is accepted.
      safe: action === ACTIONS.ATTACH || action === ACTIONS.CREATE,
      decision: 'pending', // pending | accepted | rejected
    };
  });

  rows.sort(
    (a, b) => ORDER.indexOf(a.action) - ORDER.indexOf(b.action) || b.emails - a.emails || a.email.localeCompare(b.email)
  );
  return rows;
}

export function whySummary(row) {
  const bits = [];
  if (row.wrote) bits.push(`wrote ${row.wrote}`);
  if (row.to) bits.push(`in To ${row.to}`);
  if (row.cc) bits.push(`CC ${row.cc}`);
  return bits.join(', ');
}
