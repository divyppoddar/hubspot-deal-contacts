import { createApi } from './src/hubspot.js';

// The page runs on GitHub Pages. Calls to HubSpot go through this relay (a Cloudflare Worker).
// When the page is opened from the Worker's own address, no relay address is needed.
const RELAY_URL = 'https://hubspot-deal-contacts.divyppoddar.workers.dev';
const RELAY_BASE = /\.github\.io$/.test(location.hostname) ? RELAY_URL : '';
import { createDemoApi, DEMO_SETTINGS } from './src/demo.js';
import { buildReport, applyAccepted, reportToCsv, decideRows, countDecisions, actionable } from './src/engine.js';
import { DEFAULT_SETTINGS, ACTIONS, normaliseDomains, parseDealIds, whySummary } from './src/logic.js';

// Edit these two lines for your own company before you publish or share the repo.
const PREFILL_INTERNAL = 'yourcompany.com';
const PREFILL_PARTNERS = 'partner-company.com';

const $ = (id) => document.getElementById(id);
const SAVED = 'deal-contacts-settings';

let api = null;
let report = null;
const openState = new Map(); // deal id -> open?

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el[k] = v;
  }
  for (const kid of kids.flat()) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

function loadSaved() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(SAVED) || '{}'); } catch { /* ignore */ }
  $('internal').value = s.internal ?? PREFILL_INTERNAL;
  $('partners').value = s.partners ?? PREFILL_PARTNERS;
  $('maxrec').value = s.maxrec ?? DEFAULT_SETTINGS.maxRecipients;
  return s;
}
function save() {
  if (api?.isDemo) return;
  try {
    localStorage.setItem(SAVED, JSON.stringify({
      internal: $('internal').value, partners: $('partners').value, maxrec: $('maxrec').value, pipeline: $('pipeline').value,
    }));
  } catch { /* private mode */ }
}

function showSettings(pipelines, savedPipeline) {
  $('pipeline').replaceChildren(...pipelines.map((p) => h('option', { value: p.id }, p.label)));
  if (savedPipeline) $('pipeline').value = savedPipeline;
  $('s-settings').hidden = false;
}

// Source picker: highlight the chosen card.
document.querySelectorAll('input[name=src]').forEach((r) =>
  r.addEventListener('change', () => {
    for (const k of ['pipeline', 'ids', 'list']) $(`src-${k}`).classList.toggle('on', r.value === k && r.checked);
  })
);
const sourceKind = () => document.querySelector('input[name=src]:checked').value;

$('connect').addEventListener('click', async () => {
  const token = $('token').value.trim();
  if (!token) return;
  $('connect').disabled = true;
  $('connect-msg').textContent = 'Connecting...';
  try {
    api = createApi({ token, base: RELAY_BASE });
    const pipelines = await api.listDealPipelines();
    const saved = loadSaved();
    $('demo-banner').hidden = true;
    showSettings(pipelines, saved.pipeline);
    $('connect-msg').textContent = 'Connected.';
  } catch (err) {
    api = null;
    $('connect-msg').textContent = '';
    $('connect-msg').append(h('span', { class: 'err' }, `Could not connect: ${err.message}`));
  } finally {
    $('connect').disabled = false;
  }
});

$('demo').addEventListener('click', async () => {
  api = createDemoApi({ delay: 150 });
  report = null;
  $('s-results').hidden = true;
  $('demo-banner').hidden = false;
  $('internal').value = DEMO_SETTINGS.internal;
  $('partners').value = DEMO_SETTINGS.partners;
  $('maxrec').value = DEMO_SETTINGS.maxrec;
  $('ids').value = '100001, 100002, 100004';
  $('listid').value = '555';
  showSettings(await api.listDealPipelines());
  $('connect-msg').textContent = 'Using sample data.';
});

function currentSettings() {
  return {
    internalDomains: normaliseDomains($('internal').value),
    partnerDomains: normaliseDomains($('partners').value),
    maxRecipients: Math.max(2, Number($('maxrec').value) || DEFAULT_SETTINGS.maxRecipients),
  };
}

function currentSource() {
  const kind = sourceKind();
  if (kind === 'pipeline') return { type: 'pipeline', pipelineId: $('pipeline').value };
  if (kind === 'ids') {
    const ids = parseDealIds($('ids').value);
    if (!ids.length) throw new Error('Paste at least one deal ID or deal link.');
    return { type: 'ids', ids };
  }
  const listId = $('listid').value.trim();
  if (!/^\d+$/.test(listId)) throw new Error('Enter the segment (list) ID, a number.');
  return { type: 'list', listId };
}

$('run').addEventListener('click', async () => {
  const settings = currentSettings();
  if (!settings.internalDomains.length) {
    $('run-msg').textContent = 'Enter your own company domain first, so your team is never attached.';
    return;
  }
  let source;
  try { source = currentSource(); } catch (err) { $('run-msg').textContent = err.message; return; }

  save();
  $('run').disabled = true;
  $('s-results').hidden = true;
  $('bar').hidden = false;
  $('run-msg').textContent = 'Finding deals...';
  try {
    report = await buildReport({
      api, source, settings,
      onProgress: (p) => {
        $('bar').max = p.total;
        $('bar').value = p.index;
        $('run-msg').textContent = `Deal ${p.index} of ${p.total}: ${p.name}`;
      },
    });
    openState.clear();
    $('run-msg').textContent = api.isDemo ? 'Done. Sample data only.' : 'Done. Nothing has been changed in HubSpot.';
    render();
  } catch (err) {
    $('run-msg').textContent = '';
    $('run-msg').append(h('span', { class: 'err' }, `Failed: ${err.message}`));
  } finally {
    $('run').disabled = false;
    $('bar').hidden = true;
  }
});

const stat = (label, value) => h('div', { class: 'stat' }, h('b', {}, value), label);

function tagFor(action) {
  const cls = action === ACTIONS.ATTACH ? 'attach' : action === ACTIONS.CREATE ? 'create' : 'hold';
  const text = {
    [ACTIONS.ATTACH]: 'attach',
    [ACTIONS.CREATE]: 'create + attach',
    [ACTIONS.PARTNER]: 'partner, held',
    [ACTIONS.DUPLICATE]: 'possible duplicate, held',
  }[action];
  return h('span', { class: `tag ${cls}` }, text);
}

function updateCounts() {
  const c = countDecisions(report);
  $('counts').textContent = `${c.accepted} accepted · ${c.rejected} rejected · ${c.pending} undecided` +
    (c.newContacts ? ` · ${c.newContacts} new contacts will be created` : '');
  $('apply').textContent = `Apply accepted (${c.accepted})`;
  $('apply').disabled = c.accepted === 0;
}

function personRow(r) {
  const name = [r.firstname, r.lastname].filter(Boolean).join(' ');
  const el = h('div', { class: `person ${r.decision}` });
  const set = (v) => { r.decision = r.decision === v ? 'pending' : v; render(); };
  el.append(
    h('div', {},
      h('div', {}, name || r.email, tagFor(r.action)),
      h('div', { class: 'muted' }, `${r.email} · ${whySummary(r)}`),
      r.note ? h('div', { class: 'muted' }, r.note) : ''),
    h('div', { class: 'btns' },
      h('button', { class: `small ${r.decision === 'accepted' ? 'on-accept' : 'off'}`, onclick: () => set('accepted') }, 'Accept'),
      h('button', { class: `small ${r.decision === 'rejected' ? 'on-reject' : 'off'}`, onclick: () => set('rejected') }, 'Reject')));
  return el;
}

function render() {
  const t = report.totals;
  $('stats').replaceChildren(
    stat('deals checked', t.deals), stat('to attach', t.attach), stat('to create + attach', t.create),
    stat('held for you', t.held), stat('already on deal', t.already));
  $('notes').textContent = (report.notes || []).join(' ');

  const wrap = $('deals');
  wrap.replaceChildren();
  for (const d of report.deals) {
    const rows = d.rows.filter(actionable);
    if (!rows.length) continue;
    if (!openState.has(d.deal.id)) openState.set(d.deal.id, rows.length <= 6);
    const det = h('details', { class: 'deal', open: openState.get(d.deal.id) },
      h('summary', {}, `${d.deal.name} (${rows.length})`),
      h('div', { class: 'dealbar' },
        h('button', { class: 'small ghost', onclick: () => { decideRows(report, () => 'accepted', d.deal.id); render(); } }, 'Accept all here'),
        h('button', { class: 'small ghost', onclick: () => { decideRows(report, () => 'rejected', d.deal.id); render(); } }, 'Reject all here')),
      rows.map(personRow));
    det.addEventListener('toggle', () => openState.set(d.deal.id, det.open));
    wrap.append(det);
  }
  if (!wrap.children.length) wrap.append(h('p', { class: 'muted' }, 'Every deal already has all the people from its emails.'));
  updateCounts();
  $('s-results').hidden = false;
}

$('accept-safe').addEventListener('click', () => { decideRows(report, (r) => (r.safe ? 'accepted' : undefined)); render(); });
$('reject-all').addEventListener('click', () => { decideRows(report, () => 'rejected'); render(); });
$('reset').addEventListener('click', () => { decideRows(report, () => 'pending'); render(); });

$('csv').addEventListener('click', () => {
  const blob = new Blob([reportToCsv(report)], { type: 'text/csv' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `deal-contacts-${new Date().toISOString().slice(0, 10)}.csv` });
  a.click();
  URL.revokeObjectURL(a.href);
});

$('apply').addEventListener('click', async () => {
  const c = countDecisions(report);
  if (!c.accepted) return;
  const where = api.isDemo ? 'in the sample data' : 'in HubSpot';
  if (!confirm(`Attach ${c.accepted} people to deals ${where}` + (c.newContacts ? ` and create ${c.newContacts} new contacts` : '') + '. Continue?')) return;
  $('apply').disabled = true;
  try {
    const results = await applyAccepted({
      api, report,
      onProgress: (p) => { $('apply-msg').textContent = `${p.index} of ${p.total}: ${p.email}`; },
    });
    const ok = results.filter((r) => r.ok);
    const bad = results.filter((r) => !r.ok);
    $('apply-msg').replaceChildren(
      `Done. ${ok.length} attached, ${ok.filter((r) => r.created).length} new contacts created, ${bad.length} failed.`,
      ...bad.map((r) => h('div', { class: 'err' }, `${r.email} on ${r.dealName}: ${r.error}`)));
    // Applied rows are now on the deal. Drop them from the list.
    const done = new Set(ok.map((r) => `${r.dealId}|${r.email}`));
    for (const d of report.deals) for (const r of d.rows) if (done.has(`${d.deal.id}|${r.email}`)) r.action = ACTIONS.ALREADY;
    render();
  } catch (err) {
    $('apply-msg').replaceChildren(h('span', { class: 'err' }, `Stopped: ${err.message}`));
  } finally {
    updateCounts();
  }
});

loadSaved();
