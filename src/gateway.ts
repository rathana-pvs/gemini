import { Hono, type Context } from 'hono';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { Vault } from './crypto.js';
import { KeyStore, normModel } from './store.js';
import { ClientRegistry } from './clients.js';
import { Proxy, gatewayError } from './proxy.js';
import { ProxyPool } from './proxyPool.js';
import { adminRoutes } from './admin.js';
import { UserDirectory } from './users.js';
import { LeaseStore } from './leases.js';
import { NamedProxies } from './names.js';
import { ProxyChecker } from './proxyCheck.js';
import { deviceApi, callerIp } from './deviceApi.js';

/** Methods that consume generation quota and are counted per model. */
const QUOTA_METHODS = new Set([
  'generatecontent',
  'streamgeneratecontent',
  'embedcontent',
  'batchembedcontents',
  'predict',
  'predictlongrunning',
]);

const DROP_REQUEST_HEADERS = [
  'host',
  'connection',
  'keep-alive',
  'content-length',
  'transfer-encoding',
  'authorization',
  'proxy-authorization',
  'proxy-connection',
  'x-goog-api-key',
  'accept-encoding',
  'cookie',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
];

export function extractToken(headers: Headers, query: URLSearchParams): string | null {
  const goog = headers.get('x-goog-api-key');
  if (goog) return goog.trim();
  const auth = headers.get('authorization');
  if (auth?.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return query.get('key');
}

export function detectModel(path: string, body: Uint8Array | null, openai: boolean): string | null {
  if (openai) {
    if (!body || !/\/(chat\/completions|embeddings|images\/generations)$/.test(path)) return null;
    try {
      const m = JSON.parse(new TextDecoder().decode(body)).model;
      return typeof m === 'string' && m ? normModel(m) : null;
    } catch {
      return null;
    }
  }
  const m = path.match(/\/models\/([^/:]+):([A-Za-z]+)$/);
  return m && QUOTA_METHODS.has(m[2].toLowerCase()) ? normModel(decodeURIComponent(m[1])) : null;
}

export function createGateway(cfg: Config, db: Db) {
  const vault = new Vault(cfg.masterKey);
  const store = new KeyStore(db, vault, cfg);
  const clients = new ClientRegistry(db, vault);
  const pool = new ProxyPool(db, vault, cfg.webshareApiKey);
  const checker = new ProxyChecker((ids) => pool.urls(ids), (id, health) => pool.saveHealth(id, health));
  const proxy = new Proxy(cfg, store);
  const users = new UserDirectory(db, clients);
  const names = new NamedProxies(db, cfg);
  const leases = new LeaseStore(db, vault, cfg, () => pool.sources.accountsPerProxy(), (userId, name) => names.whyNot(userId, name));

  const app = new Hono();

  app.get('/', (c) => c.redirect('/admin'));
  app.get('/health', async (c) => c.json({ ok: true, ...(await store.counts()) }));

  app.route('/api', deviceApi(users, clients, leases, names));
  app.route('/admin', adminRoutes({ cfg, store, clients, pool, users, leases, checker, names }));

  const gemini = async (c: Context) => {
    const url = new URL(c.req.url);
    let path = url.pathname;
    // Friendly alias: /openai/v1/chat/completions -> /v1beta/openai/chat/completions
    if (path.startsWith('/openai/')) path = '/v1beta/openai/' + path.slice('/openai/'.length).replace(/^v1\//, '');
    const openai = path.startsWith('/v1beta/openai/');

    const token = extractToken(c.req.raw.headers, url.searchParams);
    const client = token ? await clients.authenticate(token) : null;
    if (!client) return gatewayError(401, 'UNAUTHENTICATED', 'Missing or invalid gateway token');
    if (client.deviceId) users.touch(client.deviceId, callerIp(c));
    const rl = await clients.allow(client);
    if (!rl.ok) return gatewayError(429, 'RESOURCE_EXHAUSTED', `Client rate limit (${client.rpm}/min) exceeded`, rl.retryAfterMs);

    const query = new URLSearchParams(url.searchParams);
    query.delete('key');
    const method = c.req.method;
    const body = method === 'GET' || method === 'HEAD' ? null : new Uint8Array(await c.req.arrayBuffer());
    const headers = new Headers(c.req.raw.headers);
    for (const h of DROP_REQUEST_HEADERS) headers.delete(h);

    return proxy.handle({
      method,
      path,
      query,
      headers,
      body,
      model: detectModel(path, body, openai),
      openai,
      client,
      signal: c.req.raw.signal,
    });
  };

  app.all('/v1beta/*', gemini);
  app.all('/v1/*', gemini);
  app.all('/openai/*', gemini);
  app.notFound((c) => c.json({ error: { code: 404, message: `No route for ${c.req.path}` } }, 404));
  app.onError((err) => {
    console.error('[gateway] unhandled error', err);
    return gatewayError(500, 'INTERNAL', 'Gateway error');
  });

  return { app, store, clients, users, leases, pool, checker, names };
}
