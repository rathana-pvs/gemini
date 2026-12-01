import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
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
    await db.exec('drop table if exists gkr_keys, gkr_clients, gkr_model_state, gkr_events, gkr_usage, gkr_proxies');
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

test('manages encrypted outbound proxies and fails over through an authenticated CONNECT tunnel', async () => {
  const sockets = new Set<Socket>();
  let failedConnections = 0;
  let workingConnections = 0;
  const broken = createServer().on('connect', (_req, socket) => {
    failedConnections++;
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n');
  });
  const working = createServer().on('connect', (req, socket, head) => {
    workingConnections++;
    const expected = 'Basic ' + Buffer.from('tester:p@ss').toString('base64');
    const port = (upstream.address() as AddressInfo).port;
    if (req.headers['proxy-authorization'] !== expected || req.url !== '127.0.0.1:' + port) {
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const target = connect(port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) target.write(head);
      target.pipe(socket).pipe(target);
    });
    sockets.add(target);
    socket.on('error', () => target.destroy()).on('close', () => target.destroy());
    target.on('error', () => socket.destroy()).on('close', () => socket.destroy());
  });
  for (const server of [broken, working]) {
    server.on('connection', (socket) => sockets.add(socket));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  }

  try {
    const config = loadConfig({
      MASTER_KEY: 'master-key-for-tests-123',
      ADMIN_TOKEN: ADMIN,
      UPSTREAM_BASE: 'http://127.0.0.1:' + (upstream.address() as AddressInfo).port,
      USE_PROXY_POOL: 'true',
      LOG_REQUESTS: 'false',
    });
    const app = createGateway(config, db).app;
    const url = '/admin/api/proxies';
    const headers = { authorization: 'Bearer ' + ADMIN, 'content-type': 'application/json' };
    const request = () => app.request('/v1beta/models/proxy-test:generateContent', {
      method: 'POST', headers: { 'x-goog-api-key': clientToken, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal((await app.request(url)).status, 401);
    assert.equal((await request()).status, 503);

    for (const [server, priority] of [[broken, 10], [working, 0]] as const) {
      const proxyUrl = 'http://tester:p%40ss@127.0.0.1:' + (server.address() as AddressInfo).port;
      const response = await app.request(url, {
        method: 'POST', headers, body: JSON.stringify({ url: proxyUrl, priority }),
      });
      assert.equal(response.status, 201, await response.text());
    }

    const response = await request();
    assert.equal(response.status, 200, await response.text());
    assert.equal(failedConnections, 1);
    assert.equal(workingConnections, 1);

    const listing = await (await app.request(url, { headers })).text();
    assert.doesNotMatch(listing, /tester|p%40ss|url_enc/);
    const { proxies } = JSON.parse(listing);
    assert.ok(proxies[0].cooldownUntil > Date.now());
    assert.ok(proxies[1].lastUsedAt > 0);
    assert.equal((await app.request(url + '/' + proxies[1].id, { method: 'DELETE', headers })).status, 200);
    assert.equal((await request()).status, 503);
    assert.equal(workingConnections, 1);
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all([broken, working].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  }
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
