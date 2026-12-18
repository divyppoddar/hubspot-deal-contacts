import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

const env = { ASSETS: { fetch: async () => new Response('page') } };
const req = (method, path, headers = {}, body) =>
  new Request(`https://tool.example${path}`, { method, headers, body });

test('serves the page for normal paths', async () => {
  const res = await worker.fetch(req('GET', '/'), env);
  assert.equal(await res.text(), 'page');
});

test('refuses anything outside the allow-list, including deletes and deal writes', async () => {
  const h = { 'x-hubspot-token': 't' };
  for (const [m, p] of [
    ['DELETE', '/api/hubspot/crm/v3/objects/contacts/1'],
    ['POST', '/api/hubspot/crm/v3/objects/deals'],
    ['PATCH', '/api/hubspot/crm/v3/objects/contacts/1'],
    ['DELETE', '/api/hubspot/crm/v4/objects/deals/1/associations/contacts/2'],
    ['GET', '/api/hubspot/account-info/v3/details'],
    ['POST', '/api/hubspot/crm/v3/lists'],
    ['DELETE', '/api/hubspot/crm/v3/lists/5'],
  ]) {
    const res = await worker.fetch(req(m, p, h, m === 'POST' ? '{}' : undefined), env);
    assert.equal(res.status, 403, `${m} ${p}`);
  }
});

test('requires a token and forwards it as a bearer header without logging it', async () => {
  const none = await worker.fetch(req('GET', '/api/hubspot/crm/v3/pipelines/deals'), env);
  assert.equal(none.status, 401);

  let sent;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent = { url, init };
    return new Response('{"results":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const res = await worker.fetch(req('GET', '/api/hubspot/crm/v3/pipelines/deals', { 'x-hubspot-token': 'secret' }), env);
    assert.equal(res.status, 200);
    assert.equal(sent.url, 'https://api.hubapi.com/crm/v3/pipelines/deals');
    assert.equal(sent.init.headers.authorization, 'Bearer secret');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('allows the deal and segment reads the page needs', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{}', { status: 200 });
  try {
    for (const [m, p] of [
      ['POST', '/api/hubspot/crm/v3/objects/deals/batch/read'],
      ['GET', '/api/hubspot/crm/v3/lists/42'],
      ['GET', '/api/hubspot/crm/v3/lists/42/memberships'],
    ]) {
      const res = await worker.fetch(req(m, p, { 'x-hubspot-token': 't' }, m === 'POST' ? '{}' : undefined), env);
      assert.equal(res.status, 200, `${m} ${p}`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});
