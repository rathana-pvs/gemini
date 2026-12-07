import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { connect as netConnect, createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { checkProxy } from '../src/proxyCheck.js';
import { LeaseRelay } from '../src/relay.js';
import { Vault } from '../src/crypto.js';
import { createGateway } from '../src/gateway.js';
import { pgliteDb } from '../src/pglite.js';
import { SCHEMA } from '../src/schema.js';
import { type Db, pgDb } from '../src/db.js';
import { classify } from '../src/errors.js';
import { loadConfig } from '../src/config.js';

// ---- mock Gemini upstream ---------------------------------------------------
const calls: Array<{ key: string; path: string }> = [];
let overloadPro = false;

const err = (code: number, status: string, message: string, details: unknown[] = []) =>
  JSON.stringify({ error: { code, status, message, details } });

function mockHandler(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) {
  const auth = req.headers.authorization?.replace(/^Bearer /, '');
  const key = String(req.headers['x-goog-api-key'] ?? auth ?? '');
  const path = req.url ?? '';
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    calls.push({ key, path });
    const json = (status: number, payload: string) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(payload);
    };
    if (key === 'AIza-rate')
      return json(429, err(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded', [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier' }] },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '30s' },
      ]));
    if (key === 'AIza-daily')
      return json(429, err(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded', [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '20s' },
      ]));
    if (key === 'AIza-bad')
      return json(400, err(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', [{ reason: 'API_KEY_INVALID' }]));
    if (key !== 'AIza-good' && key !== 'AIza-sibling') return json(401, err(401, 'UNAUTHENTICATED', 'no key'));

    if (body.includes('BAD_REQUEST_TRIGGER')) return json(400, err(400, 'INVALID_ARGUMENT', 'Invalid JSON payload'));
    if (overloadPro && path.includes('gemini-pro')) return json(503, err(503, 'UNAVAILABLE', 'The model is overloaded.'));
    if (path.startsWith('/v1beta/openai/'))
      return json(200, JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hi' } }], usage: { total_tokens: 10 } }));
    if (path.includes(':streamGenerateContent')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"candidates":[{"content":{"parts":[{"text":"Hel"}]}}],"usageMetadata":{"totalTokenCount":5}}\r\n\r\n');
      setTimeout(() => {
        res.end('data: {"candidates":[{"content":{"parts":[{"text":"lo"}]}}],"usageMetadata":{"totalTokenCount":17}}\r\n\r\n');
      }, 20);
      return;
    }
    return json(200, JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: { totalTokenCount: 42 } }));
  });
}

// ---- gateway under test -----------------------------------------------------
let upstream: Server;
let gw: ReturnType<typeof createGateway>;
let db: Db;
let clientToken = '';
const ADMIN = 'admin-token-for-tests-123';
const ids: Record<string, number> = {};

const admin = (path: string, init: RequestInit = {}) =>
  gw.app.request('/admin/api' + path, {
    ...init,
    headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
  });
const gen = (model: string, body = '{"contents":[{"parts":[{"text":"hello"}]}]}', method = 'generateContent') =>
  gw.app.request(`/v1beta/models/${model}:${method}`, {
    method: 'POST',
    headers: { 'x-goog-api-key': clientToken, 'content-type': 'application/json' },
    body,
  });
const keyState = async () => {
  const list = (await (await admin('/keys')).json()) as any[];
  return Object.fromEntries(list.map((k) => [k.label, k]));
};

before(async () => {
  upstream = createServer(mockHandler).listen(0);
  await new Promise((r) => upstream.once('listening', r));
  const port = (upstream.address() as AddressInfo).port;
  const cfg = loadConfig({
    MASTER_KEY: 'master-key-for-tests-123',
    ADMIN_TOKEN: ADMIN,
    UPSTREAM_BASE: `http://127.0.0.1:${port}`,
    MAX_ATTEMPTS: '5',
    QUEUE_MAX_WAIT_MS: '0',
    RETRY_BACKOFF_MS: '5',
    FALLBACK_MODELS: 'gemini-pro=gemini-flash',
    LOG_REQUESTS: 'false',
  });
  // TEST_DATABASE_URL runs the suite against a real Postgres through postgres.js (the production driver).
  if (process.env.TEST_DATABASE_URL) {
    db = pgDb(process.env.TEST_DATABASE_URL);
    await db.exec('drop table if exists gkr_keys, gkr_clients, gkr_model_state, gkr_events, gkr_usage, gkr_proxies, gkr_webshare_accounts, gkr_settings, gkr_lease_events, gkr_leases, gkr_enrollments, gkr_devices, gkr_users, gkr_proxy_sources, gkr_name_seq cascade');
  } else {
    db = await pgliteDb();
  }
  await db.exec(SCHEMA);
  gw = createGateway(cfg, db);

  // Highest priority keys are the broken ones, so the router has to fail over through all of them.
  const res = await admin('/keys', {
    method: 'POST',
    body: JSON.stringify({
      keys: [
        { key: 'AIza-rate', label: 'rate', project: 'p1', priority: 40 },
        { key: 'AIza-sibling', label: 'sibling', project: 'p1', priority: 35 }, // same project as "rate"
        { key: 'AIza-daily', label: 'daily', project: 'p2', priority: 30 },
        { key: 'AIza-bad', label: 'bad', project: 'p3', priority: 20 },
        { key: 'AIza-good', label: 'good', project: 'p4', priority: 10 },
      ],
    }),
  });
  const out = (await res.json()) as any;
  assert.equal(out.added.length, 5);
  for (const k of Object.values(await keyState()) as any[]) ids[k.label] = k.id;

  const c = (await (await admin('/clients', { method: 'POST', body: JSON.stringify({ name: 'test-app' }) })).json()) as any;
  clientToken = c.token;
});

after(async () => {
  upstream.close();
  await db.close();
});

test('rejects requests without a valid gateway token', async () => {
  const r = await gw.app.request('/v1beta/models/gemini-flash:generateContent', { method: 'POST', body: '{}' });
  assert.equal(r.status, 401);
  const r2 = await gw.app.request('/v1beta/models/gemini-flash:generateContent?key=AIza-good', { method: 'POST', body: '{}' });
  assert.equal(r2.status, 401, 'a raw Gemini key is not a gateway token');
});

test('fails over through rate-limited, exhausted and invalid keys', async () => {
  calls.length = 0;
  const r = await gen('gemini-flash');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-gateway-key-id'), String(ids.good));
  assert.deepEqual((await r.json() as any).usageMetadata, { totalTokenCount: 42 });
  // "sibling" shares project p1 with "rate", so it is skipped once p1 is cooling.
  assert.deepEqual(calls.map((c) => c.key), ['AIza-rate', 'AIza-daily', 'AIza-bad', 'AIza-good']);
  assert.ok(calls.every((c) => !c.path.includes('key=')), 'client key must not leak upstream');

  const s = await keyState();
  assert.equal(s.rate.status, 'cooling');
  assert.ok(s.rate.cooling[0].secondsLeft > 25 && s.rate.cooling[0].secondsLeft <= 30, 'uses retryDelay from Google');
  assert.equal(s.sibling.status, 'cooling', 'cooldown is shared across the project');
  assert.equal(s.daily.status, 'exhausted');
  assert.equal(s.bad.status, 'invalid');
  assert.equal(s.good.status, 'active');
});

test('next request goes straight to the healthy key', async () => {
  calls.length = 0;
  const r = await gen('gemini-flash');
  assert.equal(r.status, 200);
  await r.text();
  assert.deepEqual(calls.map((c) => c.key), ['AIza-good']);
});

test('cooldowns are per model: another model can still use project p1', async () => {
  calls.length = 0;
  const r = await gen('gemini-lite');
  assert.equal(r.status, 200);
  await r.text();
  // "rate" key itself 429s again (mock), then sibling is skipped (now cooling for gemini-lite too), "daily" 429s, good wins.
  assert.equal(calls[0].key, 'AIza-rate');
  assert.equal(calls.at(-1)!.key, 'AIza-good');
});

test('streams SSE through and records real token usage', async () => {
  const r = await gen('gemini-flash', '{"contents":[]}', 'streamGenerateContent');
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.match(text, /Hel/);
  assert.match(text, /lo"/);
  const s = await keyState();
  assert.ok(s.good.today.tokens === 42 * 3 + 17, `tokens recorded: ${s.good.today.tokens}`);
});

test('client errors are returned as-is without retrying or penalising the key', async () => {
  calls.length = 0;
  const r = await gen('gemini-flash', '{"BAD_REQUEST_TRIGGER":1}');
  assert.equal(r.status, 400);
  assert.equal(calls.length, 1);
  assert.equal((await keyState()).good.status, 'active');
});

test('falls back to another model when the primary is overloaded', async () => {
  overloadPro = true;
  calls.length = 0;
  const r = await gen('gemini-pro');
  overloadPro = false;
  assert.equal(r.status, 200);
  assert.ok(calls.some((c) => c.path.includes('gemini-pro')));
  assert.ok(calls.at(-1)!.path.includes('/models/gemini-flash:generateContent'));
  assert.equal((await keyState()).good.status, 'active', '503 overload must not trip the breaker');
});

test('OpenAI-compatible endpoint uses Bearer auth upstream', async () => {
  calls.length = 0;
  const r = await gw.app.request('/openai/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${clientToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gemini-flash', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(r.status, 200);
  assert.equal(calls.at(-1)!.path, '/v1beta/openai/chat/completions');
  assert.equal(calls.at(-1)!.key, 'AIza-good');
});

test('returns 429 with Retry-After when every key is unavailable', async () => {
  await admin(`/keys/${ids.good}`, { method: 'PATCH', body: JSON.stringify({ enabled: false }) });
  calls.length = 0;
  const r = await gen('gemini-flash');
  assert.equal(r.status, 429);
  const ra = Number(r.headers.get('retry-after'));
  assert.ok(ra > 0 && ra <= 30, `retry-after ${ra}`);
  assert.equal(calls.length, 0, 'no upstream call when nothing is available');
  await admin(`/keys/${ids.good}`, { method: 'PATCH', body: JSON.stringify({ enabled: true }) });
});

test('reset clears cooldown for the whole project', async () => {
  await admin(`/keys/${ids.rate}/reset`, { method: 'POST' });
  const s = await keyState();
  assert.equal(s.rate.status, 'active');
  assert.equal(s.sibling.status, 'active');
});

test('client RPM limit', async () => {
  const c = (await (await admin('/clients', { method: 'POST', body: JSON.stringify({ name: 'limited', rpm: 1 }) })).json()) as any;
  const call = () =>
    gw.app.request('/v1beta/models', { headers: { 'x-goog-api-key': c.token } });
  assert.equal((await call()).status, 200);
  assert.equal((await call()).status, 429);
});

test('error classifier', () => {
  assert.equal(classify(429, '{"retryDelay": "12s"}').kind, 'rate_limit');
  assert.equal(classify(429, '{"retryDelay": "12s"}').retryAfterMs, 12_000);
  assert.equal(classify(429, 'GenerateRequestsPerDayPerProjectPerModel').kind, 'daily_quota');
  assert.equal(classify(403, 'API_KEY_SERVICE_BLOCKED').kind, 'invalid_key');
  assert.equal(classify(403, 'You do not have permission to access the File').kind, 'client_error');
  assert.equal(classify(503, '').kind, 'overloaded');
  assert.equal(classify(500, '').kind, 'transient');
  assert.equal(classify(404, '').kind, 'client_error');
});

test('client tokens can be shown again and regenerated', async () => {
  const c = (await (await admin('/clients', { method: 'POST', body: JSON.stringify({ name: 'reveal' }) })).json()) as any;
  const shown = (await (await admin(`/clients/${c.id}/token`)).json()) as any;
  assert.equal(shown.token, c.token);

  const call = (t: string) => gw.app.request('/v1beta/models', { headers: { 'x-goog-api-key': t } });
  assert.equal((await call(c.token)).status, 200);
  const fresh = (await (await admin(`/clients/${c.id}/regenerate`, { method: 'POST' })).json()) as any;
  assert.notEqual(fresh.token, c.token);
  assert.equal((await call(c.token)).status, 401, 'old token is revoked');
  assert.equal((await call(fresh.token)).status, 200);
  assert.equal(((await (await admin(`/clients/${c.id}/token`)).json()) as any).token, fresh.token);
});

test('stores proxies encrypted and never returns their credentials', async () => {
  const url = '/admin/api/proxies';
  assert.equal((await gw.app.request(url)).status, 401);
  assert.equal((await admin('/proxies', { method: 'POST', body: JSON.stringify({ url: 'ftp://h:1' }) })).status, 400);
  const added = await admin('/proxies', { method: 'POST', body: JSON.stringify({ url: 'http://tester:p%40ss@127.0.0.1:7999', label: 'secret-test', priority: 3 }) });
  assert.equal(added.status, 201, await added.text());
  assert.equal((await admin('/proxies', { method: 'POST', body: JSON.stringify({ url: 'http://tester:p%40ss@127.0.0.1:7999' }) })).status, 409);
  const listing = await (await admin('/proxies')).text();
  assert.doesNotMatch(listing, /tester|p%40ss|url_enc/);
  const proxy = JSON.parse(listing).proxies.find((p: any) => p.label === 'secret-test');
  assert.equal(proxy.origin, 'http://127.0.0.1:7999');
  const [row] = await db.query('select url_enc from gkr_proxies where id = $1', [proxy.id]);
  assert.doesNotMatch(row.url_enc, /tester/);
  assert.equal((await admin('/proxies/' + proxy.id, { method: 'DELETE' })).status, 200);
});

const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
const post = (path: string, body: unknown) => admin(path, { method: 'POST', body: JSON.stringify(body) });
const webshareSource = async (name: string, apiKey: string, extra: Record<string, unknown> = {}) =>
  (await json(post('/proxies/sources', { name, provider: 'webshare', apiKey, ...extra }))).id as number;
const withFetch = async (fake: typeof fetch, run: () => Promise<void>) => {
  const original = globalThis.fetch;
  globalThis.fetch = fake;
  try { await run(); } finally { globalThis.fetch = original; }
};

test('Webshare sources sync every page, never expose keys or logins, and mark proxies the plan dropped', async () => {
  const id = await webshareSource('Main Webshare', 'webshare-test-key');
  const pages: string[] = [];
  let listed = ['1', '2'];
  await withFetch(async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin + url.pathname, 'https://proxy.webshare.io/api/v2/proxy/list/');
    assert.equal(url.searchParams.get('mode'), 'direct');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Token webshare-test-key');
    const page = url.searchParams.get('page')!;
    pages.push(page);
    const results = listed.includes(page) ? [{ proxy_address: '192.0.2.' + page, port: 8080, valid: true, username: 'test-user', password: 'test/password', country_code: 'US' }] : [];
    return Response.json({ next: page === '1' ? 'next-page' : null, results });
  }, async () => {
    assert.deepEqual(await json(post(`/proxies/sources/${id}/sync`, {})), { added: 2, alreadyPresent: 0, found: 2, missing: 0, mode: 'direct' });
    assert.deepEqual(await json(post(`/proxies/sources/${id}/sync`, {})), { added: 0, alreadyPresent: 2, found: 2, missing: 0, mode: 'direct' });
    assert.deepEqual(pages, ['1', '2', '1', '2']);
    // The plan dropped one proxy: it is marked missing and moves to Poor proxy.
    listed = ['1'];
    assert.equal((await json(post(`/proxies/sources/${id}/sync`, {}))).missing, 1);
  });
  const listing = await (await admin('/proxies')).text();
  assert.doesNotMatch(listing, /test-user|test\/password|webshare-test-key|key_enc|url_enc/);
  const data = JSON.parse(listing);
  const mine = data.proxies.filter((p: any) => p.source?.id === id);
  assert.deepEqual(mine.map((p: any) => [p.origin, p.countryCode, p.folder]).sort(),
    [['http://192.0.2.1:8080', 'US', 'available'], ['http://192.0.2.2:8080', 'US', 'poor']]);
  const source = data.sources.find((s: any) => s.id === id);
  assert.equal(source.last4, '-key');
  assert.deepEqual(source.counts, { total: 2, used: 0, available: 1, poor: 1, room: 0 });
  assert.equal((await post(`/proxies/sources/${id}/import`, { text: '1.2.3.4:80' })).status, 400, 'provider sources do not take pasted proxies');
});

test('falls back to backbone mode for rotating and residential Webshare plans', async () => {
  // HTTP on port 80: URL drops the default port, and the proxy must still import (as http://p.webshare.io:80).
  const httpSource = await webshareSource('Residential HTTP', 'webshare-backbone-http');
  await withFetch(async (input) => Response.json({ next: null, results: new URL(String(input)).searchParams.get('mode') === 'direct' ? []
    : [{ proxy_address: null, port: 80, valid: true, username: 'httpuser-1', password: 'pw', country_code: 'US' }] }), async () => {
    assert.deepEqual(await json(post(`/proxies/sources/${httpSource}/sync`, {})), { added: 1, alreadyPresent: 0, found: 1, missing: 0, mode: 'backbone' });
  });
  assert.equal((await json(admin('/proxies'))).proxies.find((p: any) => p.source?.id === httpSource).origin, 'http://p.webshare.io:80');
  const id = await webshareSource('Residential', 'webshare-backbone-key', { protocol: 'socks5' });
  const modes: string[] = [];
  let directStatus = 200;
  await withFetch(async (input) => {
    const mode = new URL(String(input)).searchParams.get('mode')!;
    modes.push(mode);
    if (mode === 'direct') return directStatus === 200 ? Response.json({ next: null, results: [] }) : Response.json({}, { status: directStatus });
    return Response.json({ next: null, results: [
      // Residential plans leave proxy_address empty; every backbone proxy is reached through p.webshare.io.
      { proxy_address: null, port: 80, valid: true, username: 'bbuser-1', password: 'pw', country_code: 'gb' },
      { proxy_address: '198.51.100.7', port: 80, valid: true, username: 'bbuser-2', password: 'pw', country_code: 'FR' },
      { proxy_address: null, port: 80, valid: false, username: 'bbuser-3', password: 'pw' },
    ] });
  }, async () => {
    const sync = () => post(`/proxies/sources/${id}/sync`, {});
    assert.deepEqual(await json(sync()), { added: 2, alreadyPresent: 0, found: 2, missing: 0, mode: 'backbone' });
    assert.deepEqual(modes, ['direct', 'backbone']);
    directStatus = 400; // the plan refuses direct mode
    assert.deepEqual(await json(sync()), { added: 0, alreadyPresent: 2, found: 2, missing: 0, mode: 'backbone' });
    directStatus = 401; // other errors are reported, not hidden by the fallback
    const denied = await sync();
    assert.equal(denied.status, 502);
    assert.match(await denied.text(), /HTTP 401/);
  });
  const proxies = (await json(admin('/proxies'))).proxies.filter((p: any) => p.source?.id === id);
  assert.deepEqual(proxies.map((p: any) => [p.origin, p.countryCode]).sort(), [['socks5://p.webshare.io:80', 'FR'], ['socks5://p.webshare.io:80', 'GB']]);
});

test('sources: settings, secret keys, pasted proxy formats, and deleting a source', async () => {
  assert.equal((await gw.app.request('/admin/api/proxies/sources', { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await post('/proxies/sources', { name: 'x', provider: 'other' })).status, 400);
  assert.equal((await post('/proxies/sources', { name: 'x', provider: 'webshare' })).status, 400, 'Webshare needs a key');
  assert.equal((await post('/proxies/sources', { name: 'x', provider: 'manual', accountsPerProxy: 99 })).status, 400);
  const a = await webshareSource('Account A', 'webshare-account-first');
  assert.equal((await post('/proxies/sources', { name: 'Dup', provider: 'webshare', apiKey: 'webshare-account-first' })).status, 409);
  const stored = await db.query('select key_enc from gkr_proxy_sources where id = $1', [a]);
  assert.doesNotMatch(stored[0].key_enc, /webshare-account/);
  // A disabled source cannot sync; a replaced key is used on the next sync.
  const patch = (id: number, b: unknown) => admin('/proxies/sources/' + id, { method: 'PATCH', body: JSON.stringify(b) });
  assert.equal((await patch(a, { enabled: false })).status, 200);
  assert.equal((await post(`/proxies/sources/${a}/sync`, {})).status, 400);
  assert.equal((await patch(a, { enabled: true, apiKey: 'webshare-account-replaced', accountsPerProxy: 3 })).status, 200);
  const used: string[] = [];
  await withFetch(async (_i, init) => { used.push(new Headers(init?.headers).get('authorization')!); return Response.json({ next: null, results: [] }); },
    async () => { await post(`/proxies/sources/${a}/sync`, {}); });
  assert.ok(used.every((u) => u === 'Token webshare-account-replaced'));

  const manual = (await json(post('/proxies/sources', { name: 'cheep_proxy', provider: 'manual', protocol: 'socks5' }))).id;
  const pasted = await json(post(`/proxies/sources/${manual}/import`, { country: 'th', text: [
    '203.0.113.1:1080:user1:pa:ss',       // not host:port:user:pass (5 parts): invalid
    '203.0.113.2:1080:user2:pass2',
    'user3:pass3@203.0.113.3:1080',
    'http://user4:pass4@203.0.113.4:3128',
    '203.0.113.5:1080',
    '# a comment', '', 'not a proxy',
  ].join('\n') }));
  assert.deepEqual(pasted, { added: 4, alreadyPresent: 0, invalid: 2 });
  const mine = (await json(admin('/proxies'))).proxies.filter((p: any) => p.source?.id === manual);
  assert.deepEqual(mine.map((p: any) => p.origin).sort(),
    ['http://203.0.113.4:3128', 'socks5://203.0.113.2:1080', 'socks5://203.0.113.3:1080', 'socks5://203.0.113.5:1080']);
  assert.ok(mine.every((p: any) => p.countryCode === 'TH'));
  assert.equal((await post(`/proxies/sources/${manual}/import`, { text: 'user3:pass3@203.0.113.3:1080' })).status, 200);

  // Default accounts per proxy is a global setting.
  assert.equal((await admin('/proxies/settings', { method: 'PATCH', body: JSON.stringify({ accountsPerProxy: 0 }) })).status, 400);
  assert.equal((await admin('/proxies/settings', { method: 'PATCH', body: JSON.stringify({ accountsPerProxy: 2 }) })).status, 200);
  assert.equal((await json(admin('/proxies'))).accountsPerProxy, 2);
  const [setting] = await db.query("select jsonb_typeof(value) as t from gkr_settings where name = 'accounts_per_proxy'");
  assert.equal(setting.t, 'number', 'saved as JSON, not as a JSON string');
  await admin('/proxies/settings', { method: 'PATCH', body: JSON.stringify({ accountsPerProxy: 1 }) });

  // Deleting a source deletes its proxies.
  assert.equal((await admin('/proxies/sources/' + manual, { method: 'DELETE' })).status, 200);
  assert.equal((await json(admin('/proxies'))).proxies.filter((p: any) => p.source?.id === manual).length, 0);
  assert.equal((await admin('/proxies/sources/' + a, { method: 'DELETE' })).status, 200);
});

test('users enroll devices with one-time codes, and device tokens use the gateway', async () => {
  const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
  const post = (path: string, body: unknown) => admin(path, { method: 'POST', body: JSON.stringify(body) });
  const enroll = (body: unknown) =>
    gw.app.request('/api/devices/enroll', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const me = (token: string) => gw.app.request('/api/me', { headers: { authorization: `Bearer ${token}` } });
  const genAs = (token: string) =>
    gw.app.request('/v1beta/models/gemini-flash:generateContent', {
      method: 'POST',
      headers: { 'x-goog-api-key': token, 'content-type': 'application/json' },
      body: '{"contents":[{"parts":[{"text":"hello"}]}]}',
    });

  assert.equal((await post('/users', { name: '' })).status, 400);
  assert.equal((await post('/users', { name: 'Dara', email: 'not-an-email' })).status, 400);
  const { id: userId } = await json(post('/users', { name: 'Dara', email: 'dara@example.test' }));
  assert.equal((await post('/users/999999/enrollments', {})).status, 404);
  assert.equal((await post(`/users/${userId}/enrollments`, { hours: 0 })).status, 400);

  const { code } = await json(post(`/users/${userId}/enrollments`, {}));
  assert.match(code, /^en-/);
  assert.equal((await enroll({ code, pc_id: 'pc-1' })).status, 400);
  const first = await enroll({ code, pc_id: 'pc-1', name: 'Office PC' });
  assert.equal(first.status, 201);
  const device = (await first.json()) as any;
  assert.match(device.token, /^dv-/);
  assert.equal(device.user_id, userId);
  // A code works once.
  assert.equal((await enroll({ code, pc_id: 'pc-2', name: 'Other' })).status, 403);

  const self = await json(me(device.token));
  assert.deepEqual(self.user, { id: userId, name: 'Dara' });
  assert.equal(self.device.pc_id, 'pc-1');
  assert.equal((await me(clientToken)).status, 401, 'legacy tokens are not devices');

  assert.equal((await genAs(device.token)).status, 200);
  const usage = await json(admin('/usage'));
  assert.ok(usage.byUser.some((u: any) => u.name === 'Dara' && u.requests === 1));
  const [listed] = await json(admin(`/devices?user_id=${userId}`));
  assert.equal(listed.name, 'Office PC');
  assert.equal(listed.today.requests, 1);
  assert.ok(listed.last_seen_at > 0);
  const users = await json(admin('/users'));
  assert.equal(users.find((u: any) => u.id === userId).devices, 1);
  // Device tokens are not shown among legacy clients.
  assert.ok(!(await json(admin('/clients'))).some((c: any) => c.name === 'Office PC'));

  // Re-enrolling the same PC keeps the device and replaces its token.
  const again = await json(enroll({ code: (await json(post(`/users/${userId}/enrollments`, {}))).code, pc_id: 'pc-1', name: 'Office PC 2' }));
  assert.equal(again.device_id, device.device_id);
  assert.equal((await genAs(device.token)).status, 401);
  assert.equal((await genAs(again.token)).status, 200);

  // Disabling the user turns off their devices; enrollment codes for them are refused.
  assert.equal((await admin(`/users/${userId}`, { method: 'PATCH', body: JSON.stringify({ enabled: false }) })).status, 200);
  assert.equal((await genAs(again.token)).status, 401);
  assert.equal((await post(`/users/${userId}/enrollments`, {})).status, 400);
  await admin(`/users/${userId}`, { method: 'PATCH', body: JSON.stringify({ enabled: true }) });
  assert.equal((await genAs(again.token)).status, 200);

  // Disabling or removing a device revokes its token.
  await admin(`/devices/${again.device_id}`, { method: 'PATCH', body: JSON.stringify({ enabled: false }) });
  assert.equal((await genAs(again.token)).status, 401);
  assert.equal((await admin(`/devices/${again.device_id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await json(admin(`/devices?user_id=${userId}`))).length, 0);

  // Deleting a user removes their devices and tokens.
  const third = await json(enroll({ code: (await json(post(`/users/${userId}/enrollments`, {}))).code, pc_id: 'pc-3', name: 'Laptop' }));
  assert.equal((await genAs(third.token)).status, 200);
  assert.equal((await admin(`/users/${userId}`, { method: 'DELETE' })).status, 200);
  assert.equal((await genAs(third.token)).status, 401);
  assert.equal((await json(admin('/devices'))).length, 0);
});

test('proxy leases are exclusive to one user, cool down after release, and can move or swap', async () => {
  // A second instance on the same database, with the relay address set and upstream URLs exposed for testing.
  const relayGw = createGateway(loadConfig({
    MASTER_KEY: 'master-key-for-tests-123', ADMIN_TOKEN: ADMIN, LOG_REQUESTS: 'false',
    RELAY_HOST: 'relay.example.test', RELAY_PORT: '1090', LEASE_UPSTREAM_CREDENTIALS: 'true',
  }), db);
  const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
  const post = (path: string, body: unknown) => admin(path, { method: 'POST', body: JSON.stringify(body) });
  const device = async (name: string, pc: string) => {
    const { id } = await json(post('/users', { name }));
    const { code } = await json(post(`/users/${id}/enrollments`, {}));
    const res = await json(gw.app.request('/api/devices/enroll', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, pc_id: pc, name: pc }),
    }));
    return { userId: id as number, deviceId: res.device_id as number, token: res.token as string };
  };
  const call = (app: typeof gw.app, token: string, method: string, path: string, body?: unknown) =>
    app.request('/api/proxies' + path, {
      method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  const a = await device('Alice', 'pc-a');
  const b = await device('Bob', 'pc-b');
  assert.equal((await post('/proxies', { url: 'http://u1:p1@127.0.0.1:7001', label: 'jp-1', country: 'jp' })).status, 201);
  assert.equal((await post('/proxies', { url: 'http://u2:p2@127.0.0.1:7002', label: 'de-1', country: 'DE' })).status, 201);
  assert.equal((await post('/proxies', { url: 'http://u3:p3@127.0.0.1:7003', country: 'USA' })).status, 400);
  const proxyId = async (label: string) => (await json(admin('/proxies'))).proxies.find((p: any) => p.label === label).id as number;

  assert.equal((await call(gw.app, 'dv-wrong', 'POST', '/leases', { profile_id: '001' })).status, 401);
  assert.equal((await call(gw.app, clientToken, 'POST', '/leases', { profile_id: '001' })).status, 401, 'legacy tokens cannot lease');
  assert.equal((await call(gw.app, a.token, 'POST', '/leases', { profile_id: 'bad id!' })).status, 400);

  // Alice leases the JP proxy. The answer has the relay login and, in this test mode, the upstream URL.
  const first = await call(relayGw.app, a.token, 'POST', '/leases', { profile_id: '001', country: 'JP' });
  assert.equal(first.status, 201);
  const lease = (await first.json()) as any;
  assert.match(lease.id, /^ls_/);
  assert.equal(lease.country_code, 'JP');
  assert.deepEqual({ ...lease.proxy, password: typeof lease.proxy.password },
    { type: 'socks5', host: 'relay.example.test', port: 1090, username: lease.id, password: 'string' });
  assert.equal(lease.upstream, 'http://u1:p1@127.0.0.1:7001/');
  // Without RELAY_HOST no login is handed out, and the upstream stays hidden by default.
  const plain = await json(call(gw.app, a.token, 'GET', `/leases/${lease.id}`));
  assert.equal(plain.proxy, null);
  assert.equal(plain.upstream, undefined);

  // Asking again for the same profile returns the same lease and login.
  const again = await call(relayGw.app, a.token, 'POST', '/leases', { profile_id: '001', country: 'JP' });
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), lease);

  // Bob can't get Alice's proxy, nor see or change her lease.
  assert.equal((await call(gw.app, b.token, 'POST', '/leases', { profile_id: '001', country: 'JP' })).status, 503);
  assert.equal((await call(gw.app, b.token, 'GET', `/leases/${lease.id}`)).status, 404);
  assert.equal((await call(gw.app, b.token, 'DELETE', `/leases/${lease.id}`)).status, 404);
  const bobDe = await json(call(gw.app, b.token, 'POST', '/leases', { profile_id: '001', country: 'DE' }));
  assert.equal(bobDe.country_code, 'DE');

  // The admin sees who holds each proxy; the outbound Gemini pool skips leased proxies.
  const jp = (await json(admin('/proxies'))).proxies.find((p: any) => p.label === 'jp-1');
  assert.deepEqual(jp.holder, { user: { id: a.userId, name: 'Alice' }, profiles: [{ leaseId: lease.id, profileId: '001', device: { id: a.deviceId, name: 'pc-a' } }] });
  assert.equal(jp.folder, 'used');
  const active = await json(admin(`/leases?state=active&user_id=${a.userId}`));
  assert.deepEqual(active.map((l: any) => l.id), [lease.id]);

  // Move within Alice's own profiles; a profile can hold only one proxy.
  const moved = await json(call(gw.app, a.token, 'POST', `/leases/${lease.id}/move`, { profile_id: '002' }));
  assert.equal(moved.profile_id, '002');
  const de2 = await post('/proxies', { url: 'http://u4:p4@127.0.0.1:7004', label: 'de-2', country: 'DE' });
  assert.equal(de2.status, 201);
  const aliceDe = await json(call(gw.app, a.token, 'POST', '/leases', { profile_id: '003', country: 'DE' }));
  assert.equal((await call(gw.app, a.token, 'POST', `/leases/${lease.id}/move`, { profile_id: '003' })).status, 409);
  assert.equal((await call(gw.app, a.token, 'POST', `/leases/${lease.id}/move`, { profile_id: '004', device_id: b.deviceId })).status, 404);

  // Release: the proxy cools down for other users, but Alice can take it back.
  assert.equal((await call(gw.app, a.token, 'DELETE', `/leases/${lease.id}`)).status, 200);
  assert.equal((await call(gw.app, a.token, 'DELETE', `/leases/${lease.id}`)).status, 409);
  assert.equal((await call(gw.app, b.token, 'POST', '/leases', { profile_id: '002', country: 'JP' })).status, 503);
  const back = await json(call(gw.app, a.token, 'POST', '/leases', { profile_id: '002', country: 'JP' }));
  assert.notEqual(back.id, lease.id);
  assert.equal((await json(admin('/proxies'))).proxies.find((p: any) => p.label === 'jp-1').holder.profiles[0].leaseId, back.id);

  // Swap: with no other free JP proxy the old one is released; with one, the new lease uses it.
  assert.equal((await call(gw.app, a.token, 'POST', `/leases/${back.id}/swap`)).status, 503);
  const kept = await json(call(gw.app, a.token, 'POST', '/leases', { profile_id: '002', country: 'JP' }));
  assert.equal((await post('/proxies', { url: 'http://u5:p5@127.0.0.1:7005', label: 'jp-2', country: 'JP' })).status, 201);
  const swapped = await call(gw.app, a.token, 'POST', `/leases/${kept.id}/swap`);
  assert.equal(swapped.status, 201);
  const swappedLease = (await swapped.json()) as any;
  assert.equal(swappedLease.profile_id, '002');
  assert.equal((await json(admin('/proxies'))).proxies.find((p: any) => p.label === 'jp-2').holder.profiles[0].leaseId, swappedLease.id);
  const events = await json(admin(`/leases/${kept.id}/events`));
  assert.deepEqual(events.map((e: any) => e.kind), ['leased', 'released']);
  assert.equal(events[1].detail.reason, 'swapped');

  // Admin revoke, and disabling or deleting a proxy, end the lease.
  assert.equal((await post(`/leases/${swappedLease.id}/revoke`, { note: 'test' })).status, 200);
  assert.equal((await post(`/leases/${swappedLease.id}/revoke`, {})).status, 404);
  const disabled = await json(admin(`/proxies/${await proxyId('de-1')}`, { method: 'PATCH', body: JSON.stringify({ enabled: false }) }));
  assert.equal(disabled.revokedLeases, 1);
  const bobLeases = await json(call(gw.app, b.token, 'GET', '/leases'));
  assert.equal(bobLeases.length, 0);
  const removed = await json(admin(`/proxies/${await proxyId('de-2')}`, { method: 'DELETE' }));
  assert.equal(removed.revokedLeases, 1);
  assert.equal((await json(call(gw.app, a.token, 'GET', `/leases/${aliceDe.id}`))).end_reason, 'proxy_removed');

  // Racing requests for the last free proxy: exactly one wins.
  assert.equal((await post('/proxies', { url: 'http://u6:p6@127.0.0.1:7006', label: 'nz-1', country: 'NZ' })).status, 201);
  const race = await Promise.all(['a1', 'a2', 'a3'].map((p) => call(gw.app, a.token, 'POST', '/leases', { profile_id: p, country: 'NZ' }))
    .concat(['b1', 'b2'].map((p) => call(gw.app, b.token, 'POST', '/leases', { profile_id: p, country: 'NZ' }))));
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 503, 503, 503, 503]);

  // Deleting a user ends their leases first, so the proxy cools down before anyone else gets it.
  const winner = race.findIndex((r) => r.status === 201) < 3 ? a : b;
  const other = winner === a ? b : a;
  assert.equal((await admin(`/users/${winner.userId}`, { method: 'DELETE' })).status, 200);
  assert.equal((await call(gw.app, other.token, 'POST', '/leases', { profile_id: 'z', country: 'NZ' })).status, 503);
  const nz = (await json(admin('/proxies'))).proxies.find((p: any) => p.label === 'nz-1');
  assert.equal(nz.holder, null);
  assert.ok(nz.leaseCoolingUntil > Date.now());
});

test('profiles of one user share a proxy up to the limit; another user never joins it', async () => {
  const device = async (name: string, pc: string) => {
    const { id } = await json(post('/users', { name }));
    const { code } = await json(post(`/users/${id}/enrollments`, {}));
    const res = await json(gw.app.request('/api/devices/enroll', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, pc_id: pc, name: pc }),
    }));
    return { userId: id as number, token: res.token as string };
  };
  const lease = (token: string, profile: string) => gw.app.request('/api/proxies/leases', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ profile_id: profile, country: 'KR' }),
  });
  const source = (await json(post('/proxies/sources', { name: 'Shared', provider: 'manual', accountsPerProxy: 2 }))).id;
  await post(`/proxies/sources/${source}/import`, { country: 'KR', text: '198.51.100.31:8000\n198.51.100.32:8000' });
  const carol = await device('Carol', 'pc-c');
  const dan = await device('Dan', 'pc-d');

  // Carol's first two profiles share one proxy, the third gets the second proxy.
  const c1 = await json(lease(carol.token, 'p1'));
  const c2 = await json(lease(carol.token, 'p2'));
  const c3 = await json(lease(carol.token, 'p3'));
  const byLease = async () => {
    const proxies = (await json(admin('/proxies'))).proxies.filter((p: any) => p.source?.id === source);
    return Object.fromEntries(proxies.flatMap((p: any) => (p.holder?.profiles ?? []).map((h: any) => [h.leaseId, p])));
  };
  // The schema runs on every start; it must not trip over proxies that several profiles share.
  await db.exec(SCHEMA);
  let held = await byLease();
  assert.equal(held[c1.id].id, held[c2.id].id);
  assert.notEqual(held[c3.id].id, held[c1.id].id);
  assert.equal(held[c1.id].room, false);
  assert.equal(held[c3.id].room, true, 'one place left');
  // Dan gets nothing: both proxies belong to Carol, even though one has room.
  assert.equal((await lease(dan.token, 'd1')).status, 503);
  // Carol fills the room before anything else.
  const c4 = await json(lease(carol.token, 'p4'));
  held = await byLease();
  assert.equal(held[c4.id].id, held[c3.id].id);

  // When every profile leaves a proxy it rests, so Dan still can't take it yet.
  for (const l of [c3, c4]) {
    await gw.app.request(`/api/proxies/leases/${l.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${carol.token}` } });
  }
  assert.equal((await lease(dan.token, 'd1')).status, 503);
  // A proxy that failed its check is not leased.
  const freed = (await json(admin('/proxies'))).proxies.find((p: any) => p.source?.id === source && !p.holder);
  await db.query('update gkr_proxies set lease_cooling_until = 0 where id = $1', [freed.id]);
  await db.query(`update gkr_proxies set health = '{"grade":"dead"}' where id = $1`, [freed.id]);
  assert.equal((await lease(dan.token, 'd1')).status, 503);
  assert.equal((await json(admin('/proxies'))).proxies.find((p: any) => p.id === freed.id).folder, 'poor');
  await db.query(`update gkr_proxies set health = '{"grade":"slow"}' where id = $1`, [freed.id]);
  assert.equal((await lease(dan.token, 'd1')).status, 201, 'slow proxies stay usable');
  await admin('/proxies/sources/' + source, { method: 'DELETE' });
});

test('per-user proxy limit, revoking all leases of a user, and proxy time for billing', async () => {
  const { id: userId } = await json(post('/users', { name: 'Erin', max_proxies: 1 }));
  const { code } = await json(post(`/users/${userId}/enrollments`, {}));
  const { token } = await json(gw.app.request('/api/devices/enroll', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, pc_id: 'pc-e', name: 'pc-e' }),
  }));
  const device = (method: string, path: string, body?: unknown) => gw.app.request('/api' + path, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const lease = (profile: string) => device('POST', '/proxies/leases', { profile_id: profile, country: 'SE' });
  const erin = async () => (await json(admin('/users'))).find((u: any) => u.id === userId);
  const source = (await json(post('/proxies/sources', { name: 'Limits', provider: 'manual', accountsPerProxy: 1 }))).id;
  await post(`/proxies/sources/${source}/import`, { country: 'SE', text: [1, 2, 3, 4, 5, 6].map((n) => `198.51.100.${40 + n}:8000`).join('\n') });

  // Bad limits are refused; the limit shows on the Users list and to the device.
  for (const bad of [-1, 1.5, '3', 100_001]) assert.equal((await admin(`/users/${userId}`, { method: 'PATCH', body: JSON.stringify({ max_proxies: bad }) })).status, 400);
  // A lease carries where its proxy exits (from the server's last check), so devices needn't look it up.
  await db.query('update gkr_proxies set health = $1::text::jsonb, checked_at = 5 where source_id = $2', [
    JSON.stringify({ exit_ip: '203.0.113.9', country_code: 'SE', city: 'Stockholm', timezone: 'Europe/Stockholm', grade: 'good' }), source]);
  const first = await lease('e1');
  assert.equal(first.status, 201);
  assert.deepEqual((await first.json()).location,
    { exit_ip: '203.0.113.9', country_code: 'SE', city: 'Stockholm', timezone: 'Europe/Stockholm', checked_at: 5 });
  const capped = await lease('e2');
  assert.equal(capped.status, 409);
  assert.match((await capped.json()).error, /hold 1 proxy at a time/);
  assert.deepEqual((await erin()).proxies, { held: 1, max: 1 });
  assert.deepEqual((await json(device('GET', '/me'))).proxies, { held: 1, max: 1 });

  // Raising the limit lets more in. Racing requests for new proxies never go past it.
  assert.equal((await admin(`/users/${userId}`, { method: 'PATCH', body: JSON.stringify({ max_proxies: 3 }) })).status, 200);
  const race = await Promise.all(['r1', 'r2', 'r3', 'r4'].map(lease));
  assert.equal(race.filter((r) => r.status === 201).length, 2, 'only two more fit under a limit of 3');
  assert.deepEqual((await erin()).proxies, { held: 3, max: 3 });

  // No limit at all.
  assert.equal((await admin(`/users/${userId}`, { method: 'PATCH', body: JSON.stringify({ max_proxies: null }) })).status, 200);
  assert.equal((await lease('e5')).status, 201);
  assert.deepEqual((await erin()).proxies, { held: 4, max: null });

  // Revoke all: every lease ends, the user stays enabled and holds nothing.
  assert.equal((await post('/users/999999/revoke-leases', {})).status, 404);
  assert.deepEqual(await json(post(`/users/${userId}/revoke-leases`, { note: 'unpaid' })), { revoked: 4 });
  assert.deepEqual((await erin()).proxies, { held: 0, max: null });
  assert.equal((await erin()).enabled, true);
  assert.equal((await json(device('GET', '/proxies/leases'))).length, 0);

  // The PC reports its phones and accounts; the admin sees them per device and per user.
  const report = (body: unknown) => gw.app.request('/api/me/inventory', {
    method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const mine = (await json(admin(`/leases?state=ended&user_id=${userId}`)))[0].id;
  const good = {
    phones: [{ id: 'ph_aaaa1111', label: 'Pixel 7', model: 'Pixel 7', android: '14', accounts: 3, last_seen: 1000, status: 'online', busy: true },
      { id: 'ph_bbbb2222', label: 'Galaxy', accounts: 1, status: 'sleeping' }],
    accounts: { browser: 2, phone: 4 },
    account_list: [{ id: 'ac_11112222', name: 'Page 1', phone: 'ph_aaaa1111', stage: 'attention', reason: 'Facebook asked to log in', lease: mine },
      { id: 'ac_33334444', name: 'Page 2', phone: null, stage: 'bogus', lease: 'ls_notmine12345' }],
    // A lease of another user (or made up) is dropped; the user's own is kept.
    leases: { [mine]: { browser: 1, phones: { ph_aaaa1111: 2 } }, ls_notmine12345: { browser: 1, phones: {} } },
  };
  assert.equal((await gw.app.request('/api/me/inventory', { method: 'PUT', body: '{}' })).status, 401);
  for (const bad of [null, { ...good, phones: 'x' }, { ...good, phones: [{ id: 'bad id!' }] }, { ...good, accounts: { browser: -1, phone: 0 } },
    { ...good, leases: { ls_abcdefgh1234: { browser: 0, phones: { ph_unknown1: 1 } } } }, { ...good, leases: { nope: { browser: 0, phones: {} } } },
    { ...good, account_list: [{ id: 'nope', name: 'x' }] }, { ...good, account_list: [{ id: 'ac_55556666', phone: 'ph_unknown1' }] }]) {
    assert.equal((await report(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await report({ ...good, extra: 'ignored' })).status, 200);
  const pc = (await json(admin(`/devices?user_id=${userId}`)))[0];
  assert.deepEqual(pc.inventory.phones[1], { id: 'ph_bbbb2222', label: 'Galaxy', model: null, android: null, accounts: 1, last_seen: null, status: null, busy: false });
  assert.deepEqual([pc.inventory.phones[0].status, pc.inventory.phones[0].busy], ['online', true]);
  // The user's lease is saved, but it has ended: the admin pages leave it and its account out (3 → 2 on the phone).
  const [saved] = await db.query('select inventory from gkr_devices where id = $1', [pc.id]);
  assert.deepEqual(saved.inventory.leases, { [mine]: good.leases[mine] });
  assert.deepEqual(pc.inventory.leases, {});
  assert.deepEqual(pc.inventory.account_list, [{ id: 'ac_33334444', name: 'Page 2', phone: null, stage: null, reason: null, lease: null }]);
  assert.deepEqual([pc.inventory.phones[0].accounts, pc.inventory.accounts], [2, { browser: 2, phone: 3 }]);
  assert.ok(pc.inventory_at > 0);
  const listed = await erin();
  assert.deepEqual([listed.devices, listed.phones, listed.accounts], [1, 2, 5]);

  // Billing: leases on one proxy are merged (profiles sharing it count once) and cut to the period;
  // a lease whose proxy was deleted counts on its own.
  const { id: billId } = await json(post('/users', { name: 'Billing' }));
  const proxyId = (await json(admin('/proxies'))).proxies.find((p: any) => p.source?.id === source).id;
  const add = (id: string, proxy: number | null, start: number, end: number) => db.query(
    `insert into gkr_leases (id, proxy_id, user_id, profile_id, secret_hash, secret_enc, state, started_at, ended_at, end_reason)
     values ($1, $2, $3, $1, 'x', 'x', 'released', $4, $5, 'released')`, [id, proxy, billId, start, end]);
  await add('ls_billing0001', proxyId, 1000, 5000);
  await add('ls_billing0002', proxyId, 3000, 8000);
  await add('ls_billing0003', proxyId, 10000, 12000);
  await add('ls_billing0004', null, 0, 1000);
  const bill = async (from: number, to: number) => (await json(admin(`/billing?user_id=${billId}&from=${from}&to=${to}`)))[0];
  const all = await bill(0, 20000);
  assert.equal(all.ms, 7000 + 2000 + 1000);
  assert.equal(all.leases, 4);
  assert.deepEqual(all.proxies.map((p: any) => [p.id, p.ms, p.leases]), [[proxyId, 9000, 3], [null, 1000, 1]]);
  assert.equal((await bill(4000, 11000)).ms, 4000 + 1000);
  assert.equal(await bill(20000, 30000), undefined);
  assert.equal((await admin('/billing?from=10&to=5')).status, 400);
  const ended = await json(admin(`/leases?state=ended&user_id=${userId}`));
  assert.deepEqual([...new Set(ended.map((l: any) => l.end_reason))], ['revoked']);
});

test('proxy check measures speed and location through HTTP and SOCKS5 proxies, and grades failures', async () => {
  // Stand-ins for the speed and location services (plain HTTP so the test needs no certificates).
  const target = createServer((req, res) => {
    if (req.url === '/') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ip: '203.0.113.9', country_code: 'de', city: 'Berlin', timezone: { id: 'Europe/Berlin' } }));
    if (req.url?.startsWith('/__down')) return res.writeHead(200, { 'content-length': '400000' }).end(Buffer.alloc(400_000));
    if (req.url === '/__up') { req.resume(); req.on('end', () => res.writeHead(200).end('ok')); return; }
    res.writeHead(404).end();
  }).listen(0, '127.0.0.1');
  await new Promise((r) => target.once('listening', r));
  const targetPort = (target.address() as AddressInfo).port;
  const sockets = new Set<Socket>();
  const pipeTo = (client: Socket, head: Buffer, onOpen: () => void) => {
    const upstreamSocket = netConnect(targetPort, '127.0.0.1', () => { onOpen(); if (head.length) upstreamSocket.write(head); upstreamSocket.pipe(client).pipe(upstreamSocket); });
    sockets.add(upstreamSocket);
    client.on('error', () => upstreamSocket.destroy()).on('close', () => upstreamSocket.destroy());
    upstreamSocket.on('error', () => client.destroy());
  };
  const httpProxy = createServer().on('connect', (req, socket, head) => {
    sockets.add(socket as Socket);
    if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('u:p@ss').toString('base64')) return socket.end('HTTP/1.1 407 No\r\n\r\n');
    pipeTo(socket as Socket, head, () => socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'));
  }).listen(0, '127.0.0.1');
  const socksProxy = createTcpServer((socket) => {
    sockets.add(socket);
    let stage = 0;
    socket.on('data', function onData(c) {
      if (stage === 0) { socket.write(Buffer.from([5, 2])); stage = 1; return; }
      if (stage === 1) {
        const ulen = c[1], user = c.subarray(2, 2 + ulen).toString(), pass = c.subarray(3 + ulen, 3 + ulen + c[2 + ulen]).toString();
        socket.write(Buffer.from([1, user === 'su' && pass === 'sp' ? 0 : 1])); stage = 2; return;
      }
      socket.off('data', onData);
      pipeTo(socket, Buffer.alloc(0), () => socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0])));
    });
  }).listen(0, '127.0.0.1');
  await Promise.all([httpProxy, socksProxy].map((srv) => new Promise((r) => srv.once('listening', r))));
  const targets = { speedHost: 'speed.test', geoHost: 'geo.test', port: targetPort, tls: false };
  try {
    for (const proxy of [`http://u:p%40ss@127.0.0.1:${(httpProxy.address() as AddressInfo).port}`, `socks5://su:sp@127.0.0.1:${(socksProxy.address() as AddressInfo).port}`]) {
      const health = await checkProxy(new URL(proxy), targets);
      assert.equal(health.reachable, true, proxy);
      assert.equal(health.grade, 'good', proxy + ' ' + health.error);
      assert.deepEqual([health.exit_ip, health.country_code, health.city, health.timezone], ['203.0.113.9', 'DE', 'Berlin', 'Europe/Berlin']);
      assert.ok(health.download_mbps! > 1 && health.upload_mbps! > 1);
      assert.ok(health.connect_ms! >= 0);
    }
    const wrongLogin = await checkProxy(new URL(`http://u:wrong@127.0.0.1:${(httpProxy.address() as AddressInfo).port}`), targets);
    assert.deepEqual([wrongLogin.grade, wrongLogin.error], ['dead', 'The proxy rejected its username or password']);
    const closed = createTcpServer().listen(0, '127.0.0.1');
    await new Promise((r) => closed.once('listening', r));
    const port = (closed.address() as AddressInfo).port;
    closed.close();
    assert.equal((await checkProxy(new URL(`socks5://127.0.0.1:${port}`), targets)).grade, 'dead');
  } finally {
    for (const sock of sockets) sock.destroy();
    for (const srv of [target, httpProxy, socksProxy]) srv.close();
  }
});

test('the SOCKS5 relay carries traffic only for active leases, through the hidden upstream proxy', async () => {
  // Target: echoes what it receives. Upstream: an HTTP CONNECT proxy with a login, standing in for Webshare.
  const target = createTcpServer((s) => s.on('error', () => {}).pipe(s)).listen(0, '127.0.0.1');
  const seen: string[] = [];
  const sockets = new Set<Socket>();
  const upstreamProxy = createServer().on('connect', (req, socket, head) => {
    sockets.add(socket as Socket);
    socket.on('error', () => {});
    if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('wu:wp').toString('base64')) return socket.end('HTTP/1.1 407 No\r\n\r\n');
    seen.push(req.url ?? '');
    const [host, port] = (req.url ?? '').split(':');
    const out = netConnect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) out.write(head);
      out.pipe(socket as Socket).pipe(out);
    });
    sockets.add(out);
    out.on('error', () => socket.destroy());
  }).listen(0, '127.0.0.1');
  await Promise.all([target, upstreamProxy].map((srv) => new Promise((r) => srv.once('listening', r))));
  const targetPort = (target.address() as AddressInfo).port;

  const relay = new LeaseRelay(db, new Vault('master-key-for-tests-123'), { cacheMs: 0, recheckMs: 50 });
  const { port: relayPort } = await relay.listen(0, '127.0.0.1');
  const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
  const post = (path: string, body: unknown) => admin(path, { method: 'POST', body: JSON.stringify(body) });

  /** A minimal SOCKS5 client: returns the open socket, or the failing stage and code. */
  const socks = (user: string, pass: string, host: string, port: number) => new Promise<{ socket?: Socket; failed?: string }>((resolve) => {
    const s = netConnect(relayPort, '127.0.0.1');
    sockets.add(s);
    let buf = Buffer.alloc(0), stage = 0;
    s.on('error', () => resolve({ failed: 'error' }));
    s.on('close', () => resolve({ failed: `closed at ${stage}` }));
    s.on('data', function onData(c) {
      buf = Buffer.concat([buf, c]);
      if (stage === 0 && buf.length >= 2) {
        if (buf[1] !== 2) return resolve({ failed: 'method' });
        buf = buf.subarray(2); stage = 1;
        const u = Buffer.from(user), p = Buffer.from(pass);
        s.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
      }
      if (stage === 1 && buf.length >= 2) {
        if (buf[1] !== 0) return resolve({ failed: 'auth' });
        buf = buf.subarray(2); stage = 2;
        const h = Buffer.from(host);
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([port >> 8, port & 255])]));
      }
      if (stage === 2 && buf.length >= 10) {
        if (buf[1] !== 0) return resolve({ failed: `connect ${buf[1]}` });
        s.off('data', onData); stage = 3;
        resolve({ socket: s });
      }
    });
    s.write(Buffer.from([5, 1, 2]));
  });
  const echo = (s: Socket, text: string) => new Promise<string>((resolve) => { s.once('data', (c) => resolve(c.toString())); s.write(text); });
  const closed = (s: Socket) => new Promise<void>((resolve) => (s.destroyed ? resolve() : s.once('close', () => resolve())));

  try {
    const { id: userId } = await json(post('/users', { name: 'Relay user' }));
    const { code } = await json(post(`/users/${userId}/enrollments`, {}));
    const { token } = await json(gw.app.request('/api/devices/enroll', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, pc_id: 'pc-relay', name: 'pc-relay' }),
    }));
    const upstreamUrl = `http://wu:wp@127.0.0.1:${(upstreamProxy.address() as AddressInfo).port}`;
    assert.equal((await post('/proxies', { url: upstreamUrl, label: 'relay-1', country: 'NL' })).status, 201);
    const relayGw = createGateway(loadConfig({
      MASTER_KEY: 'master-key-for-tests-123', ADMIN_TOKEN: ADMIN, LOG_REQUESTS: 'false', RELAY_HOST: '127.0.0.1', RELAY_PORT: String(relayPort),
    }), db);
    const lease = await json(relayGw.app.request('/api/proxies/leases', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ profile_id: 'r1', country: 'NL' }),
    }));
    assert.equal(lease.upstream, undefined, 'devices never see the upstream proxy');
    const { username, password } = lease.proxy;

    // Wrong logins and unknown leases are refused at the login step.
    assert.deepEqual(await socks(username, 'wrong', '127.0.0.1', targetPort), { failed: 'auth' });
    assert.deepEqual(await socks('ls_unknownlease1', password, '127.0.0.1', targetPort), { failed: 'auth' });
    assert.deepEqual(await socks('not-a-lease', password, '127.0.0.1', targetPort), { failed: 'auth' });

    // The right login reaches the target through the upstream proxy, which got its own login from the relay.
    const ok = await socks(username, password, '127.0.0.1', targetPort);
    assert.ok(ok.socket, ok.failed);
    assert.equal(await echo(ok.socket!, 'hello through the relay'), 'hello through the relay');
    assert.deepEqual(seen, [`127.0.0.1:${targetPort}`]);
    assert.deepEqual(relay.connections(), { [username]: 2 });

    // Disabling the proxy cuts the open connection and refuses new ones; turning it back on lets the lease in again.
    const proxyId = (await json(admin('/proxies'))).proxies.find((p: any) => p.label === 'relay-1').id;
    await relay.recheck();
    await db.query('update gkr_proxies set enabled = false where id = $1', [proxyId]);
    await relay.recheck();
    await closed(ok.socket!);
    assert.deepEqual(await socks(username, password, '127.0.0.1', targetPort), { failed: 'auth' });
    await db.query('update gkr_proxies set enabled = true where id = $1', [proxyId]);
    const again = await socks(username, password, '127.0.0.1', targetPort);
    assert.ok(again.socket, again.failed);

    // Revoking the lease closes its connections on the next check (every 50 ms here) and the login stops working.
    assert.equal((await post(`/leases/${lease.id}/revoke`, { note: 'test' })).status, 200);
    await closed(again.socket!);
    assert.deepEqual(await socks(username, password, '127.0.0.1', targetPort), { failed: 'auth' });
    assert.deepEqual(relay.connections(), {});
  } finally {
    await relay.close();
    for (const sock of sockets) sock.destroy();
    for (const srv of [target, upstreamProxy]) srv.close();
  }
});

// ---- named proxies ------------------------------------------------------------
const jsonOf = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>;
const adminPost = (path: string, body: unknown) => admin(path, { method: 'POST', body: JSON.stringify(body) });
async function enrolledDevice(name: string, pc: string) {
  const { id } = await jsonOf(adminPost('/users', { name }));
  const { code } = await jsonOf(adminPost(`/users/${id}/enrollments`, {}));
  const res = await jsonOf(gw.app.request('/api/devices/enroll', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, pc_id: pc, name: pc }),
  }));
  return { userId: id as number, token: res.token as string };
}
/** Adds a proxy that was checked healthy (or not) in a city. */
async function checkedProxy(url: string, label: string, cityName: string, grade = 'good', connectMs = 50) {
  assert.equal((await adminPost('/proxies', { url, label })).status, 201);
  const [row] = await db.query('select id from gkr_proxies where label = $1', [label]);
  await db.query('update gkr_proxies set health = $2::text::jsonb where id = $1', [row.id, JSON.stringify({
    grade, city: cityName, exit_ip: '203.0.113.' + row.id, country_code: 'US', connect_ms: connectMs, checked_at: Date.now(),
  })]);
  return Number(row.id);
}

test('named proxies: global names per city, taken by city or name, never another city, and kept through replacement', async () => {
  const app = createGateway(loadConfig({
    MASTER_KEY: 'master-key-for-tests-123', ADMIN_TOKEN: ADMIN, LOG_REQUESTS: 'false', RELAY_HOST: 'relay.example.test', RELAY_PORT: '1080',
  }), db).app;
  const call = (token: string, method: string, path: string, body?: unknown) => app.request('/api/proxies' + path, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal((await admin('/names/settings', { method: 'PATCH', body: JSON.stringify({ sparesPerCity: 1, autoName: true }) })).status, 200);
  const ny = [
    await checkedProxy('http://n1:p@127.0.0.1:7101', 'ny-a', 'New York', 'good', 20),
    await checkedProxy('http://n2:p@127.0.0.1:7102', 'ny-b', 'New York', 'good', 30),
    await checkedProxy('http://n3:p@127.0.0.1:7103', 'ny-c', 'New York', 'slow', 40),
  ];
  await checkedProxy('http://l1:p@127.0.0.1:7111', 'la-a', 'Los Angeles');
  await checkedProxy('http://s1:p@127.0.0.1:7121', 'sv-a', 'Smallville');
  await checkedProxy('http://d1:p@127.0.0.1:7131', 'ny-dead', 'New York', 'dead');

  // The best two NY proxies get names; one NY and the only LA proxy stay spares; an unknown city waits for a code.
  const pass = await jsonOf(adminPost('/names/maintain', {}));
  // (Proxies checked by earlier tests are named too; this test looks at its own cities.)
  const mine = (c: string) => ['NY', 'LA'].includes(c);
  assert.deepEqual(pass.named.filter((n: string) => mine(n.split('-')[0])).sort(), ['NY-1', 'NY-2']);
  const list = await jsonOf(admin('/names'));
  assert.deepEqual(list.names.filter((n: any) => mine(n.city)).map((n: any) => [n.name, n.proxyId]), [['NY-1', ny[0]], ['NY-2', ny[1]]]);
  assert.deepEqual(list.cities.filter((c: any) => mine(c.city)).map((c: any) => [c.city, c.names, c.free, c.spares]), [['LA', 0, 0, 1], ['NY', 2, 2, 1]]);
  assert.deepEqual(list.unmappedCities, [{ city: 'Smallville', count: 1 }]);
  assert.equal((await jsonOf(adminPost('/names/maintain', {}))).named.length, 0, 'spares are kept');

  const carol = await enrolledDevice('Carol', 'pc-carol');
  const dave = await enrolledDevice('Dave', 'pc-dave');
  assert.deepEqual((await jsonOf(call(carol.token, 'GET', '/cities'))).filter((c: any) => mine(c.city)), [{ city: 'NY', free: 2 }]);

  // Auto mode: any free NY name. The user sees the name and the relay login, never the IP.
  const res = await call(carol.token, 'POST', '/leases', { profile_id: 'c1', city: 'ny' });
  assert.equal(res.status, 201);
  const lease = await res.json() as any;
  // Auto mode picks among free names; `mineName` is Carol's, `other` the one left.
  assert.ok(['NY-1', 'NY-2'].includes(lease.name));
  const mineName = lease.name as string, other = mineName === 'NY-1' ? 'NY-2' : 'NY-1';
  const [mineId, otherId] = mineName === 'NY-1' ? [ny[0], ny[1]] : [ny[1], ny[0]];
  assert.equal(lease.city, 'NY');
  assert.equal(lease.down, false);
  assert.equal(lease.proxy.username, mineName);
  assert.doesNotMatch(JSON.stringify(lease), /203\.0\.113|127\.0\.0\.1/);
  // No NY name for LA, and no fallback to another city.
  const la = await call(carol.token, 'POST', '/leases', { profile_id: 'c2', city: 'LA' });
  assert.equal(la.status, 503);
  assert.match((await la.json() as any).error, /No free proxy in LA/);
  assert.equal((await call(carol.token, 'POST', '/leases', { profile_id: 'c3', city: 'NY', country: 'US' })).status, 400);

  // By name: taken, unknown, then free.
  const taken = await call(dave.token, 'POST', '/leases', { profile_id: 'd1', name: mineName });
  assert.equal(taken.status, 409);
  assert.match((await taken.json() as any).error, new RegExp(`${mineName} is in use`));
  assert.equal((await call(dave.token, 'POST', '/leases', { profile_id: 'd1', name: 'NY-99' })).status, 404);
  assert.deepEqual(await jsonOf(call(dave.token, 'GET', '/names?city=NY')), [{ name: other, city: 'NY', yours: false, down: false }]);
  const daveLease = await jsonOf(call(dave.token, 'POST', '/leases', { profile_id: 'd1', name: other.toLowerCase() }));
  assert.equal(daveLease.name, other);
  // Auto mode never repeats a name the user holds, even when the server lets profiles share a proxy.
  await admin('/proxies/settings', { method: 'PATCH', body: JSON.stringify({ accountsPerProxy: 3 }) });
  assert.equal((await call(dave.token, 'POST', '/leases', { profile_id: 'd2', city: 'NY' })).status, 503);
  assert.equal((await jsonOf(call(dave.token, 'POST', '/leases', { profile_id: 'd2', name: other }))).name, other, 'by name it may share');
  assert.equal((await call(dave.token, 'DELETE', `/leases/${(await jsonOf(call(dave.token, 'GET', '/leases'))).find((l: any) => l.profile_id === 'd2').id}`)).status, 200);
  await admin('/proxies/settings', { method: 'PATCH', body: JSON.stringify({ accountsPerProxy: 1 }) });
  // Spares are not handed out: NY has no free name left.
  assert.equal((await call(dave.token, 'POST', '/leases', { profile_id: 'd2', city: 'NY' })).status, 503);
  assert.deepEqual((await jsonOf(call(dave.token, 'GET', '/names'))).filter((n: any) => n.yours), [{ name: other, city: 'NY', yours: true, down: false }]);

  // Carol's proxy dies while she is using it: it waits until she has been idle, then moves to the NY spare.
  await db.query(`update gkr_proxies set health = jsonb_set(health, '{grade}', '"dead"'), traffic_at = $2 where id = $1`, [mineId, Date.now()]);
  const busy = await jsonOf(adminPost('/names/maintain', {}));
  assert.deepEqual([busy.replaced.length, busy.waiting.filter((n: string) => n.startsWith('NY'))], [0, [mineName]]);
  assert.equal((await jsonOf(call(carol.token, 'GET', `/leases/${lease.id}`))).down, true);
  await db.query('update gkr_proxies set traffic_at = 0 where id = $1', [mineId]);
  const moved = await jsonOf(adminPost('/names/maintain', {}));
  assert.deepEqual(moved.replaced.filter((m: any) => m.name.startsWith('NY')).map((m: any) => [m.name, m.from, m.to, m.leases]), [[mineName, mineId, ny[2], [lease.id]]]);
  const after = await jsonOf(call(carol.token, 'GET', `/leases/${lease.id}`));
  assert.deepEqual([after.name, after.proxy.username, after.proxy.password, after.down], [mineName, mineName, lease.proxy.password, false]);
  const events = await jsonOf(admin(`/leases/${lease.id}/events`));
  assert.equal(events.at(-1).kind, 'replaced');
  // The dead proxy rests before anyone else can get it, and is not a spare while dead.
  const [old] = await db.query('select name, holder_user_id, last_user_id, lease_cooling_until from gkr_proxies where id = $1', [mineId]);
  assert.equal(old.name, null);
  assert.equal(old.holder_user_id, null);
  assert.equal(Number(old.last_user_id), carol.userId);
  assert.ok(Number(old.lease_cooling_until) > Date.now());

  // Dave's dies with no NY spare left: it keeps its name and shows as down; it never moves to LA.
  await db.query(`update gkr_proxies set health = jsonb_set(health, '{grade}', '"dead"') where id = $1`, [otherId]);
  const stuck = await jsonOf(adminPost('/names/maintain', {}));
  assert.deepEqual(stuck.waiting.filter((n: string) => n.startsWith('NY')), [other]);
  assert.equal((await jsonOf(call(dave.token, 'GET', `/leases/${daveLease.id}`))).down, true);
  const forced = await adminPost(`/names/${other}/replace`, { force: true });
  assert.equal(forced.status, 409);

  // Admin: names on demand, never reused; a name in use can't be deleted.
  assert.equal((await jsonOf(adminPost('/names', { city: 'LA' }))).name, 'LA-1');
  assert.equal((await admin('/names/LA-1', { method: 'DELETE' })).status, 200);
  assert.equal((await jsonOf(adminPost('/names', { city: 'LA' }))).name, 'LA-2');
  assert.equal((await adminPost('/names', { city: 'LA' })).status, 409, 'no healthy unnamed LA proxy left');
  assert.equal((await admin(`/names/${mineName}`, { method: 'DELETE' })).status, 409);
  // A city code from the admin: the unknown city's proxy can then be named.
  const sv = (await jsonOf(admin('/proxies'))).proxies.find((p: any) => p.label === 'sv-a').id;
  assert.equal((await jsonOf(adminPost('/names', { city: 'SV', proxyId: sv }))).name, 'SV-1');

  // Releasing keeps the name on its proxy; it rests for others but Carol may take it back at once.
  assert.equal((await call(carol.token, 'DELETE', `/leases/${lease.id}`)).status, 200);
  assert.match((await jsonOf(call(dave.token, 'POST', '/leases', { profile_id: 'd3', name: mineName }))).error, /resting/);
  assert.equal((await jsonOf(call(carol.token, 'POST', '/leases', { profile_id: 'c1', name: mineName }))).name, mineName);
});

test('the relay logs in by proxy name and follows the name to its new upstream', async () => {
  const target = createTcpServer((s) => s.on('error', () => {}).pipe(s)).listen(0, '127.0.0.1');
  const sockets = new Set<Socket>();
  const seen: string[] = [];
  const upstream = (tag: string) => createServer().on('connect', (req, socket, head) => {
    sockets.add(socket as Socket);
    socket.on('error', () => {});
    seen.push(tag);
    const [host, port] = (req.url ?? '').split(':');
    const out = netConnect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) out.write(head);
      out.pipe(socket as Socket).pipe(out);
    });
    sockets.add(out);
    out.on('error', () => socket.destroy());
  }).listen(0, '127.0.0.1');
  const [ua, ub] = [upstream('A'), upstream('B')];
  await Promise.all([target, ua, ub].map((srv) => new Promise((r) => srv.once('listening', r))));
  const relay = new LeaseRelay(db, new Vault('master-key-for-tests-123'), { cacheMs: 0, recheckMs: 60_000 });
  const { port: relayPort } = await relay.listen(0, '127.0.0.1');
  const socks = (user: string, pass: string) => new Promise<Socket | null>((resolve) => {
    const s = netConnect(relayPort, '127.0.0.1');
    sockets.add(s);
    let stage = 0;
    s.on('error', () => resolve(null)).on('close', () => resolve(null));
    s.on('data', function onData(c) {
      if (stage === 0) {
        stage = 1;
        const u = Buffer.from(user), p = Buffer.from(pass);
        s.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
      } else if (stage === 1) {
        if (c[1] !== 0) return resolve(null);
        stage = 2;
        const port = (target.address() as AddressInfo).port;
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, 9]), Buffer.from('127.0.0.1'), Buffer.from([port >> 8, port & 255])]));
      } else if (stage === 2) {
        s.off('data', onData);
        resolve(c[1] === 0 ? s : null);
      }
    });
    s.write(Buffer.from([5, 1, 2]));
  });
  const echo = (s: Socket, text: string) => new Promise<string>((resolve) => { s.once('data', (c) => resolve(c.toString())); s.write(text); });
  try {
    await admin('/names/settings', { method: 'PATCH', body: JSON.stringify({ sparesPerCity: 1 }) });
    const a = await checkedProxy(`http://127.0.0.1:${(ua.address() as AddressInfo).port}`, 'tyo-a', 'Tokyo', 'good', 10);
    const b = await checkedProxy(`http://127.0.0.1:${(ub.address() as AddressInfo).port}`, 'tyo-b', 'Tokyo', 'good', 90);
    assert.deepEqual((await jsonOf(adminPost('/names/maintain', {}))).named.filter((n: string) => n.startsWith('TYO')), ['TYO-1']);
    const erin = await enrolledDevice('Erin', 'pc-erin');
    const app = createGateway(loadConfig({
      MASTER_KEY: 'master-key-for-tests-123', ADMIN_TOKEN: ADMIN, LOG_REQUESTS: 'false', RELAY_HOST: '127.0.0.1', RELAY_PORT: String(relayPort),
    }), db).app;
    const lease = await jsonOf(app.request('/api/proxies/leases', {
      method: 'POST', headers: { authorization: `Bearer ${erin.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ profile_id: 'e1', city: 'TYO' }),
    }));
    assert.equal(lease.proxy.username, 'TYO-1');

    assert.equal(await socks('TYO-1', 'wrong'), null);
    assert.equal(await socks('TYO-2', lease.proxy.password), null);
    const first = await socks('tyo-1', lease.proxy.password);
    assert.ok(first);
    assert.equal(await echo(first!, 'via A'), 'via A');
    assert.deepEqual(seen, ['A']);
    assert.deepEqual(relay.connections(), { [lease.id]: 2 });
    // The relay records traffic, so a plain replace waits; a forced one moves the name and cuts the connection.
    await relay.recheck();
    const [row] = await db.query('select traffic_at from gkr_proxies where id = $1', [a]);
    assert.ok(Number(row.traffic_at) > Date.now() - 5_000);
    const waiting = await adminPost('/names/TYO-1/replace', {});
    assert.equal(waiting.status, 202);
    assert.equal((await waiting.json() as any).reason, 'busy');
    const forced = await jsonOf(adminPost('/names/TYO-1/replace', { force: true }));
    assert.deepEqual([forced.moved, forced.to], [true, b]);
    const closed = new Promise<void>((r) => first!.once('close', () => r()));
    await relay.recheck();
    await closed;
    // Same login, new upstream.
    const second = await socks('TYO-1', lease.proxy.password);
    assert.ok(second);
    assert.equal(await echo(second!, 'via B'), 'via B');
    assert.deepEqual(seen, ['A', 'B']);
  } finally {
    await relay.close();
    for (const s of sockets) s.destroy();
    for (const srv of [target, ua, ub]) srv.close();
  }
});

test('a PC report is read against the leases active now, is flagged when old, and can be cleared', async () => {
  const app = createGateway(loadConfig({
    MASTER_KEY: 'master-key-for-tests-123', ADMIN_TOKEN: ADMIN, LOG_REQUESTS: 'false', RELAY_HOST: 'relay.example.test',
  }), db).app;
  await admin('/names/settings', { method: 'PATCH', body: JSON.stringify({ sparesPerCity: 0 }) });
  await checkedProxy('http://r1:p@127.0.0.1:7201', 'rep-a', 'Seoul');
  await checkedProxy('http://r2:p@127.0.0.1:7202', 'rep-b', 'Seoul');
  await adminPost('/names/maintain', {});
  const frank = await enrolledDevice('Frank', 'pc-frank');
  const call = (method: string, path: string, body?: unknown) => app.request('/api' + path, {
    method, headers: { authorization: `Bearer ${frank.token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const one = await jsonOf(call('POST', '/proxies/leases', { profile_id: 's1', city: 'SEL' }));
  const two = await jsonOf(call('POST', '/proxies/leases', { profile_id: 's2', city: 'SEL' }));
  const phone = { id: 'ph_abcdef', label: 'Pixel', model: null, android: null, accounts: 2, last_seen: null, status: 'online', busy: false };
  assert.equal((await call('PUT', '/me/inventory', {
    phones: [phone], accounts: { browser: 1, phone: 2 },
    account_list: [
      { id: 'ac_aaaaaaaa1', name: 'A', phone: 'ph_abcdef', stage: 'ready', reason: null, lease: one.id },
      { id: 'ac_aaaaaaaa2', name: 'B', phone: 'ph_abcdef', stage: 'new', reason: null, lease: two.id },
      { id: 'ac_aaaaaaaa3', name: 'C', phone: null, stage: 'new', reason: null, lease: two.id },
    ],
    leases: { [one.id]: { browser: 0, phones: { ph_abcdef: 1 } }, [two.id]: { browser: 1, phones: { ph_abcdef: 1 } } },
  })).status, 200);
  const device = async () => (await jsonOf(admin(`/devices?user_id=${frank.userId}`)))[0];
  let d = await device();
  assert.deepEqual(d.inventory.lease_names, { [one.id]: one.name, [two.id]: two.name });
  assert.equal(d.inventory_stale, false);

  // The second lease ends (released on the server): its accounts and their counts drop out of the report.
  assert.equal((await call('DELETE', `/proxies/leases/${two.id}`)).status, 200);
  d = await device();
  assert.deepEqual(d.inventory.account_list.map((a: any) => a.name), ['A']);
  assert.deepEqual([d.inventory.accounts, d.inventory.phones[0].accounts, Object.keys(d.inventory.leases)], [{ browser: 0, phone: 1 }, 1, [one.id]]);
  const user = (await jsonOf(admin('/users'))).find((u: any) => u.id === frank.userId);
  assert.deepEqual([user.phones, user.accounts], [1, 1]);

  // No report for a while: flagged as out of date. Clearing forgets it until the next report.
  await db.query('update gkr_devices set inventory_at = $2 where id = $1', [d.id, Date.now() - 60 * 60_000]);
  assert.equal((await device()).inventory_stale, true);
  assert.equal((await adminPost(`/devices/${d.id}/clear-report`, {})).status, 200);
  d = await device();
  assert.deepEqual([d.inventory, d.inventory_stale], [null, false]);
});
