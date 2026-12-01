import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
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
    await db.exec('drop table if exists gkr_keys, gkr_clients, gkr_model_state, gkr_events, gkr_usage, gkr_proxies, gkr_webshare_accounts, gkr_settings, gkr_lease_events, gkr_leases, gkr_enrollments, gkr_devices, gkr_users cascade');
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
  assert.equal((await admin('/proxies', { method: 'POST', body: JSON.stringify({ url: 'socks5://h:1' }) })).status, 400);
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

test('imports Webshare direct proxies from each page without exporting credentials or duplicating entries', async () => {
  const cfg = loadConfig({
    MASTER_KEY: 'master-key-for-tests-123', ADMIN_TOKEN: ADMIN, WEBSHARE_API_KEY: 'webshare-test-key',
  });
  const app = createGateway(cfg, db).app;
  const originalFetch = globalThis.fetch;
  const pages: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://proxy.webshare.io');
    assert.equal(url.pathname, '/api/v2/proxy/list/');
    assert.equal(url.searchParams.get('mode'), 'direct');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Token webshare-test-key');
    const page = url.searchParams.get('page')!;
    pages.push(page);
    return Response.json({
      next: page === '1' ? 'next-page' : null,
      results: [{
        proxy_address: '192.0.2.' + page, port: 8080, valid: true,
        username: 'test-user', password: 'test/password', country_code: 'US',
      }],
    });
  };
  const headers = { authorization: 'Bearer ' + ADMIN };
  const path = '/admin/api/proxies';
  try {
    assert.deepEqual(await (await app.request(path + '/import/webshare', { method: 'POST', headers })).json(),
      { added: 2, alreadyPresent: 0 });
    assert.deepEqual(await (await app.request(path + '/import/webshare', { method: 'POST', headers })).json(),
      { added: 0, alreadyPresent: 2 });
    assert.deepEqual(pages, ['1', '2', '1', '2']);
    const listing = await (await app.request(path, { headers })).text();
    assert.match(listing, /Webshare US/);
    assert.doesNotMatch(listing, /test-user|test\/password|webshare-test-key/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('admin manages multiple encrypted Webshare accounts and imports using the selected key', async () => {
  const path = '/proxies/webshare/accounts';
  const add = (label: string, apiKey: string) => admin(path, { method: 'POST', body: JSON.stringify({ label, apiKey }) });
  const patch = (id: number, body: unknown) => admin(path + '/' + id, { method: 'PATCH', body: JSON.stringify(body) });
  const importAccount = (accountId: unknown) => admin('/proxies/import/webshare', { method: 'POST', body: JSON.stringify({ accountId }) });
  assert.equal((await gw.app.request('/admin/api' + path, { method: 'POST', body: '{}' })).status, 401);
  assert.equal((await add('invalid', 'has spaces here')).status, 400);
  const first = await add('First account', 'webshare-account-first');
  assert.equal(first.status, 201);
  const a = (await first.json() as any).id;
  const second = await add('Second account', 'webshare-account-second');
  assert.equal(second.status, 201);
  const b = (await second.json() as any).id;
  assert.equal((await add('Duplicate', 'webshare-account-first')).status, 409);
  assert.equal((await patch(a, { apiKey: 'webshare-account-second' })).status, 409);

  const stored = await db.query('select key_enc from gkr_webshare_accounts');
  for (const row of stored) assert.doesNotMatch(row.key_enc, /webshare-account/);
  // A fresh gateway instance must use the persisted accounts, without env keys.
  const fresh = createGateway(loadConfig({ MASTER_KEY: 'master-key-for-tests-123', ADMIN_TOKEN: ADMIN }), db);
  const listing = await (await fresh.app.request('/admin/api/proxies', { headers: { authorization: 'Bearer ' + ADMIN } })).text();
  assert.doesNotMatch(listing, /webshare-account-first|webshare-account-second|key_enc|key_hash/);
  assert.equal(JSON.parse(listing).webshareAccounts.length, 2);

  const originalFetch = globalThis.fetch;
  const used: string[] = [];
  globalThis.fetch = async (_input, init) => {
    const auth = new Headers(init?.headers).get('authorization')!;
    used.push(auth);
    const last = auth.includes('second') ? '22' : '21';
    return Response.json({ next: null, results: [{
      proxy_address: '192.0.2.' + last, port: 8080, valid: true,
      username: 'multi-user', password: 'multi-password', country_code: 'US',
    }] });
  };
  try {
    assert.deepEqual(await (await importAccount(a)).json(), { added: 1, alreadyPresent: 0 });
    assert.deepEqual(await (await importAccount(b)).json(), { added: 1, alreadyPresent: 0 });
    assert.deepEqual(await (await importAccount(a)).json(), { added: 0, alreadyPresent: 1 });
    assert.equal((await importAccount('not-an-id')).status, 400);
    assert.equal((await importAccount(999999)).status, 404);
    assert.equal((await patch(a, { enabled: false })).status, 200);
    assert.equal((await importAccount(a)).status, 404);
    assert.equal(used.length, 3);
    assert.equal((await patch(a, { enabled: true, label: 'Renamed', apiKey: 'webshare-account-replaced' })).status, 200);
    await importAccount(a);
    assert.deepEqual(used, ['Token webshare-account-first', 'Token webshare-account-second', 'Token webshare-account-first', 'Token webshare-account-replaced']);
    globalThis.fetch = async () => new Response('', { status: 401 });
    assert.deepEqual(await (await importAccount(b)).json(), { error: 'Webshare returned HTTP 401' });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal((await admin(path + '/' + a, { method: 'DELETE' })).status, 200);
  assert.equal((await importAccount(a)).status, 404);
  assert.equal((await admin(path + '/' + b, { method: 'DELETE' })).status, 200);
  const remaining = await (await admin('/proxies')).json() as any;
  assert.equal(remaining.webshareAccounts.length, 0);
  assert.ok(remaining.proxies.some((p: any) => p.origin === 'http://192.0.2.21:8080'));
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
  assert.deepEqual(jp.holder, { leaseId: lease.id, profileId: '001', user: { id: a.userId, name: 'Alice' }, device: { id: a.deviceId, name: 'pc-a' } });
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
  assert.equal((await json(admin('/proxies'))).proxies.find((p: any) => p.label === 'jp-1').holder.leaseId, back.id);

  // Swap: with no other free JP proxy the old one is released; with one, the new lease uses it.
  assert.equal((await call(gw.app, a.token, 'POST', `/leases/${back.id}/swap`)).status, 503);
  const kept = await json(call(gw.app, a.token, 'POST', '/leases', { profile_id: '002', country: 'JP' }));
  assert.equal((await post('/proxies', { url: 'http://u5:p5@127.0.0.1:7005', label: 'jp-2', country: 'JP' })).status, 201);
  const swapped = await call(gw.app, a.token, 'POST', `/leases/${kept.id}/swap`);
  assert.equal(swapped.status, 201);
  const swappedLease = (await swapped.json()) as any;
  assert.equal(swappedLease.profile_id, '002');
  assert.equal((await json(admin('/proxies'))).proxies.find((p: any) => p.label === 'jp-2').holder.leaseId, swappedLease.id);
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
