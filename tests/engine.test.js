import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, applyAccepted, reportToCsv, decideRows, countDecisions, resolveDeals } from '../public/src/engine.js';
import { createApi } from '../public/src/hubspot.js';
import { createDemoApi } from '../public/src/demo.js';
import { ACTIONS } from '../public/src/logic.js';

const settings = { internalDomains: ['ourco.example'], partnerDomains: [], maxRecipients: 15 };
const pipe = { type: 'pipeline', pipelineId: 'p' };

// A tiny in-memory HubSpot. Same shape as createApi().
function fakeHubspot() {
  const contacts = new Map([['exists@client.example', { id: '100', email: 'exists@client.example', firstname: 'Ex', lastname: 'Ists' }]]);
  let nextId = 200;
  const dealContacts = { d1: [], d2: [{ id: '100', email: 'exists@client.example', firstname: 'Ex', lastname: 'Ists' }] };
  const calls = { created: [], associated: [] };
  const emails = {
    d1: [{ id: 'e1', subject: 'Quote', from: 'exists@client.example', to: 'rep@ourco.example', cc: 'brand.new@client.example', timestamp: '2026-12-02T00:00:00Z' }],
    d2: [{ id: 'e2', subject: 'Call', from: 'rep@ourco.example', to: 'exists@client.example', cc: 'brand.new@client.example', timestamp: '2026-12-03T00:00:00Z' }],
  };
  const deals = { d1: { id: 'd1', name: 'Deal One', closed: false }, d2: { id: 'd2', name: 'Deal Two', closed: true } };
  const api = {
    listOpenDeals: async () => [deals.d1, deals.d2],
    getDealsByIds: async (ids) => ids.map((i) => deals[i]).filter(Boolean),
    getListDealIds: async () => ({ name: 'Segment', ids: ['d1', 'zzz'] }),
    getDealEmails: async (id) => emails[id],
    getDealContacts: async (id) => dealContacts[id],
    findContactsByEmails: async (list) => new Map(list.filter((e) => contacts.has(e)).map((e) => [e, contacts.get(e)])),
    createContact: async (row) => {
      const id = String(nextId++);
      contacts.set(row.email, { id, email: row.email });
      calls.created.push(row.email);
      return id;
    },
    associateContactToDeal: async (dealId, contactId) => calls.associated.push([dealId, contactId]),
  };
  return { api, calls };
}

test('dry run reports without writing anything, and nothing is accepted by default', async () => {
  const { api, calls } = fakeHubspot();
  const report = await buildReport({ api, source: pipe, settings });
  assert.equal(report.totals.deals, 2);
  assert.equal(report.totals.attach, 1);
  assert.equal(report.totals.create, 2);
  assert.equal(report.totals.already, 1);
  assert.deepEqual(calls, { created: [], associated: [] });
  assert.deepEqual(countDecisions(report), { pending: 3, accepted: 0, rejected: 0, newContacts: 0 });
  assert.match(reportToCsv(report), /brand\.new@client\.example/);
  // Applying with nothing accepted does nothing.
  assert.deepEqual(await applyAccepted({ api, report }), []);
});

test('deal sources: ids, segment, and warnings for missing or closed deals', async () => {
  const { api } = fakeHubspot();
  const byIds = await resolveDeals(api, { type: 'ids', ids: ['d1', 'd2', '999'] });
  assert.deepEqual(byIds.deals.map((d) => d.id), ['d1', 'd2']);
  assert.match(byIds.notes.join(' '), /999/);
  assert.match(byIds.notes.join(' '), /closed/);

  const bySegment = await resolveDeals(api, { type: 'list', listId: '5' });
  assert.deepEqual(bySegment.deals.map((d) => d.id), ['d1']);
  assert.match(bySegment.notes.join(' '), /zzz/);

  const report = await buildReport({ api, source: { type: 'ids', ids: ['d1'] }, settings });
  assert.equal(report.deals.length, 1);
});

test('accept all safe, then apply: creates a new person once and attaches to both deals', async () => {
  const { api, calls } = fakeHubspot();
  const report = await buildReport({ api, source: pipe, settings });
  decideRows(report, (r) => (r.safe ? 'accepted' : undefined));
  assert.deepEqual(countDecisions(report), { pending: 0, accepted: 3, rejected: 0, newContacts: 2 });
  const results = await applyAccepted({ api, report });
  assert.equal(results.filter((r) => r.ok).length, 3);
  assert.deepEqual(calls.created, ['brand.new@client.example'], 'created once, not once per deal');
  assert.equal(calls.associated.length, 3);
});

test('rejected and undecided rows are left alone, and one failure does not stop the rest', async () => {
  const { api, calls } = fakeHubspot();
  const report = await buildReport({ api, source: pipe, settings });
  decideRows(report, (r) => (r.email === 'exists@client.example' ? 'rejected' : 'accepted'));
  const real = api.associateContactToDeal;
  api.associateContactToDeal = async (d, c) => {
    if (d === 'd1') throw new Error('boom');
    return real(d, c);
  };
  const results = await applyAccepted({ api, report });
  assert.equal(results.filter((r) => !r.ok).length, 1);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.ok(!calls.associated.some(([, c]) => c === '100'), 'rejected contact untouched');
});

test('accept or reject all within one deal only', async () => {
  const { api } = fakeHubspot();
  const report = await buildReport({ api, source: pipe, settings });
  decideRows(report, () => 'accepted', 'd1');
  const d1 = report.deals.find((d) => d.deal.id === 'd1').rows;
  const d2 = report.deals.find((d) => d.deal.id === 'd2').rows;
  assert.ok(d1.every((r) => r.decision === 'accepted'));
  assert.ok(d2.every((r) => r.decision === 'pending'));
});

test('sample-data mode: every kind of row appears, and Apply then makes the next dry run quiet', async () => {
  const api = createDemoApi();
  const s = { internalDomains: ['ourco.example'], partnerDomains: ['partner.example'], maxRecipients: 15 };
  const report = await buildReport({ api, source: { type: 'pipeline', pipelineId: 'demo' }, settings: s });

  const all = report.deals.flatMap((d) => d.rows.map((r) => [r.email, r.action]));
  const find = (e) => all.find(([x]) => x === e)?.[1];
  assert.equal(find('liam.ortiz@northwind.example'), ACTIONS.ATTACH);
  assert.equal(find('maya.patel@northwind.example'), ACTIONS.CREATE);
  assert.equal(find('pat.partner@partner.example'), ACTIONS.PARTNER);
  assert.equal(find('noor.haddad@contoso-group.example'), ACTIONS.DUPLICATE);
  assert.equal(find('ava.chen@northwind.example'), ACTIONS.ALREADY);
  assert.equal(find('tomas.berg@northwind.example'), undefined, 'calendar reply ignored');
  assert.equal(find('investor0@fund.example'), undefined, 'broadcast ignored');
  assert.equal(find('ivy.lund@globex.example'), undefined, 'closed deal not in the pipeline run');

  decideRows(report, (r) => (r.safe ? 'accepted' : undefined));
  const results = await applyAccepted({ api, report });
  assert.ok(results.every((r) => r.ok));

  const again = await buildReport({ api, source: { type: 'pipeline', pipelineId: 'demo' }, settings: s });
  assert.equal(again.totals.attach + again.totals.create, 0, 'nothing left to do');
  assert.equal(again.totals.held, 2, 'partner and duplicate still wait for a human');
});

// The HTTP client against a fake fetch: right URLs, token header, paging, retries, 409 handling.
test('hubspot client: paging, token header, retry on 429, existing-contact 409, deals by id, segments', async () => {
  const seen = [];
  let tries = 0;
  const fetchImpl = async (url, init) => {
    seen.push([init.method, url, init.headers['x-hubspot-token']]);
    const res = (status, body, headers = {}) => ({
      ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null },
      text: async () => JSON.stringify(body),
    });
    if (url.endsWith('/crm/v3/objects/deals/search')) {
      const after = JSON.parse(init.body).after;
      return after
        ? res(200, { results: [{ id: 2, properties: { dealname: 'B' } }] })
        : res(200, { results: [{ id: 1, properties: { dealname: 'A' } }], paging: { next: { after: '1' } } });
    }
    if (url.endsWith('/crm/v3/objects/deals/batch/read')) {
      return res(200, { results: [{ id: 7, properties: { dealname: 'Seven', hs_is_closed: 'true' } }] });
    }
    if (url.endsWith('/crm/v3/lists/42')) return res(200, { list: { objectTypeId: '0-3', name: 'Hot' } });
    if (url.endsWith('/crm/v3/lists/43')) return res(200, { list: { objectTypeId: '0-1', name: 'People' } });
    if (url.includes('/crm/v3/lists/42/memberships')) return res(200, { results: [{ recordId: '7' }, { recordId: '8' }] });
    if (url.includes('/associations/emails')) {
      tries++;
      return tries === 1 ? res(429, {}, { 'retry-after': '0' }) : res(200, { results: [] });
    }
    if (url.endsWith('/crm/v3/objects/contacts')) return res(409, { message: 'Contact already exists. Existing ID: 777' });
    return res(200, {});
  };
  const api = createApi({ token: 'T', fetchImpl });
  assert.deepEqual((await api.listOpenDeals('p')).map((d) => d.name), ['A', 'B']);
  assert.deepEqual(await api.getDealEmails('1'), []);
  assert.equal(tries, 2, 'retried once after 429');
  assert.equal(await api.createContact({ email: 'x@y.example' }), '777');
  assert.deepEqual(await api.getDealsByIds(['7']), [{ id: '7', name: 'Seven', closed: true }]);
  assert.deepEqual(await api.getListDealIds('42'), { name: 'Hot', ids: ['7', '8'] });
  await assert.rejects(api.getListDealIds('43'), /not a deal list/);
  assert.ok(seen.every(([, url, tok]) => url.startsWith('/api/hubspot/') && tok === 'T'));
});
