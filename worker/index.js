// Cloudflare Worker. Serves the page and relays a short allow-list of HubSpot calls.
// The token arrives in an `x-hubspot-token` header on each request and is forwarded.
// It is never stored, logged or put in a URL.

const HUBSPOT = 'https://api.hubapi.com';

// The only calls this tool may make. Anything else (including every delete) is refused.
const ALLOWED = [
  ['GET', /^\/crm\/v3\/pipelines\/deals$/],
  ['POST', /^\/crm\/v3\/objects\/deals\/(search|batch\/read)$/],
  ['GET', /^\/crm\/v3\/lists\/\d+$/],
  ['GET', /^\/crm\/v3\/lists\/\d+\/memberships$/],
  ['GET', /^\/crm\/v4\/objects\/deals\/\d+\/associations\/(emails|contacts)$/],
  ['POST', /^\/crm\/v3\/objects\/emails\/batch\/read$/],
  ['POST', /^\/crm\/v3\/objects\/contacts\/(search|batch\/read)$/],
  ['POST', /^\/crm\/v3\/objects\/contacts$/],
  ['PUT', /^\/crm\/v4\/objects\/deals\/\d+\/associations\/default\/contacts\/\d+$/],
];

function cors(env, request) {
  // Same-origin (page served by this Worker) needs no CORS. Set ALLOWED_ORIGIN only
  // if you host the page somewhere else, e.g. GitHub Pages.
  const origin = env.ALLOWED_ORIGIN;
  if (!origin || request.headers.get('origin') !== origin) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
    'access-control-allow-headers': 'content-type,x-hubspot-token',
    vary: 'origin',
  };
}

const json = (status, body, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...extra } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (!url.pathname.startsWith('/api/hubspot/')) {
      return env.ASSETS ? env.ASSETS.fetch(request) : new Response('Not found', { status: 404 });
    }

    const headers = cors(env, request);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });

    const path = url.pathname.slice('/api/hubspot'.length);
    const allowed = ALLOWED.some(([m, re]) => m === request.method && re.test(path));
    if (!allowed) return json(403, { message: 'This call is not allowed by the proxy.' }, headers);

    const token = request.headers.get('x-hubspot-token');
    if (!token) return json(401, { message: 'Missing HubSpot token.' }, headers);

    const upstream = await fetch(HUBSPOT + path + url.search, {
      method: request.method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: request.method === 'GET' ? undefined : await request.text(),
    });

    const out = new Headers({ 'content-type': upstream.headers.get('content-type') || 'application/json', ...headers });
    const retry = upstream.headers.get('retry-after');
    if (retry) out.set('retry-after', retry);
    return new Response(upstream.body, { status: upstream.status, headers: out });
  },
};
