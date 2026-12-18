// Ties the rules (logic.js) to HubSpot calls. Takes any object shaped like hubspot.js's api,
// which is what lets the tests and the sample-data mode run against a fake.
import { analyseEmails, decide, ACTIONS } from './logic.js';

/**
 * source is one of:
 *   { type: 'pipeline', pipelineId }   every open deal in the pipeline
 *   { type: 'ids', ids: [...] }        just these deals
 *   { type: 'list', listId }           every deal in a HubSpot segment
 * Returns { deals, notes }. Notes are plain-language warnings (for example ids that were not found).
 */
export async function resolveDeals(api, source) {
  const notes = [];
  if (source.type === 'pipeline') {
    return { deals: await api.listOpenDeals(source.pipelineId), notes };
  }
  let ids = source.ids || [];
  if (source.type === 'list') {
    const found = await api.getListDealIds(source.listId);
    ids = found.ids;
    if (!ids.length) notes.push(`The segment "${found.name}" has no deals in it.`);
  }
  const deals = ids.length ? await api.getDealsByIds(ids) : [];
  const got = new Set(deals.map((d) => d.id));
  const missing = ids.filter((id) => !got.has(String(id)));
  if (missing.length) notes.push(`Not found, or no access: ${missing.join(', ')}`);
  const closed = deals.filter((d) => d.closed);
  if (closed.length) notes.push(`${closed.length} ${closed.length === 1 ? 'deal is' : 'deals are'} closed. ${closed.length === 1 ? 'It is' : 'They are'} included because you picked ${closed.length === 1 ? 'it' : 'them'}.`);
  return { deals, notes };
}

export async function buildReport({ api, source, settings, onProgress = () => {} }) {
  const { deals, notes } = await resolveDeals(api, source);
  const knownCache = new Map(); // email -> contact | null
  const report = [];
  const totals = { deals: deals.length, emails: 0, attach: 0, create: 0, held: 0, already: 0 };

  for (let i = 0; i < deals.length; i++) {
    const deal = deals[i];
    onProgress({ step: 'deal', index: i + 1, total: deals.length, name: deal.name });

    const emails = await api.getDealEmails(deal.id);
    const { people, stats } = analyseEmails(emails, settings);
    const dealContacts = await api.getDealContacts(deal.id);

    const missing = people.map((p) => p.email).filter((e) => !knownCache.has(e));
    if (missing.length) {
      const found = await api.findContactsByEmails(missing);
      for (const e of missing) knownCache.set(e, found.get(e) || null);
    }
    const known = new Map();
    for (const p of people) if (knownCache.get(p.email)) known.set(p.email, knownCache.get(p.email));

    const rows = decide(people, dealContacts, known, settings);
    totals.emails += stats.emails;
    for (const r of rows) {
      if (r.action === ACTIONS.ATTACH) totals.attach++;
      else if (r.action === ACTIONS.CREATE) totals.create++;
      else if (r.action === ACTIONS.ALREADY) totals.already++;
      else totals.held++;
    }
    report.push({ deal: { id: deal.id, name: deal.name }, stats, existingContacts: dealContacts.length, rows });
  }
  return { generatedAt: new Date().toISOString(), totals, notes, deals: report };
}

export const actionable = (row) => row.action !== ACTIONS.ALREADY;

/** Set the decision on many rows at once. `pick(row, deal)` returns 'accepted', 'rejected', 'pending' or undefined (leave alone). */
export function decideRows(report, pick, onlyDealId = null) {
  for (const d of report.deals) {
    if (onlyDealId && d.deal.id !== onlyDealId) continue;
    for (const r of d.rows) {
      if (!actionable(r)) continue;
      const v = pick(r, d.deal);
      if (v) r.decision = v;
    }
  }
}

export function countDecisions(report) {
  const c = { pending: 0, accepted: 0, rejected: 0, newContacts: 0 };
  for (const d of report.deals)
    for (const r of d.rows) {
      if (!actionable(r)) continue;
      c[r.decision]++;
      if (r.decision === 'accepted' && !r.contactId) c.newContacts++;
    }
  return c;
}

/**
 * Apply only accepted rows. Creates the contact first if it doesn't exist.
 * Never removes anything. One failure does not stop the rest.
 */
export async function applyAccepted({ api, report, onProgress = () => {} }) {
  const results = [];
  const created = new Map(); // email -> contactId, so one person isn't created twice across deals

  const todo = [];
  for (const d of report.deals)
    for (const r of d.rows) if (actionable(r) && r.decision === 'accepted') todo.push({ deal: d.deal, row: r });

  for (let i = 0; i < todo.length; i++) {
    const { deal, row } = todo[i];
    onProgress({ step: 'apply', index: i + 1, total: todo.length, email: row.email, deal: deal.name });
    try {
      let contactId = row.contactId || created.get(row.email);
      let madeNew = false;
      if (!contactId) {
        // Look once more right before creating, in case it appeared since the dry run.
        const again = await api.findContactsByEmails([row.email]);
        if (again.get(row.email)) contactId = again.get(row.email).id;
      }
      if (!contactId) {
        contactId = await api.createContact(row);
        created.set(row.email, contactId);
        madeNew = true;
      }
      await api.associateContactToDeal(deal.id, contactId);
      results.push({ dealId: deal.id, dealName: deal.name, email: row.email, contactId, created: madeNew, ok: true });
    } catch (err) {
      results.push({ dealId: deal.id, dealName: deal.name, email: row.email, ok: false, error: err.message });
    }
  }
  return results;
}

export function reportToCsv(report) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['deal_id', 'deal', 'email', 'first_name', 'last_name', 'action', 'decision', 'wrote', 'to', 'cc', 'emails', 'last_seen', 'contact_id', 'note'];
  const lines = [head.join(',')];
  for (const d of report.deals)
    for (const r of d.rows)
      lines.push(
        [d.deal.id, d.deal.name, r.email, r.firstname, r.lastname, r.action, r.decision, r.wrote, r.to, r.cc, r.emails, r.lastSeen, r.contactId, r.note]
          .map(esc)
          .join(',')
      );
  return lines.join('\n');
}
