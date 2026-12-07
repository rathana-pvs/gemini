import { Hono } from 'hono';
import type { Config } from './config.js';
import { safeEqual } from './crypto.js';
import { type KeyInput, type KeyStore, validLimits } from './store.js';
import type { ClientRegistry } from './clients.js';
import { pacificDay } from './time.js';
import type { ProxyPool } from './proxyPool.js';
import { proxyAdmin } from './proxyAdmin.js';
import { ADMIN_PAGE } from './adminPage.js';
import type { UserDirectory } from './users.js';
import { userAdmin } from './userAdmin.js';
import type { LeaseStore } from './leases.js';
import { leaseAdmin } from './leaseAdmin.js';
import type { ProxyChecker } from './proxyCheck.js';
import type { NamedProxies } from './names.js';
import { nameAdmin } from './nameAdmin.js';

interface Deps {
  cfg: Config;
  store: KeyStore;
  clients: ClientRegistry;
  pool: ProxyPool;
  users: UserDirectory;
  leases: LeaseStore;
  checker: ProxyChecker;
  names: NamedProxies;
}

export function adminRoutes({ cfg, store, clients, pool, users, leases, checker, names }: Deps) {
  const r = new Hono();

  // No caching: after a server update the browser loads the new page, not the old one.
  r.get('/', (c) => c.html(ADMIN_PAGE, 200, { 'cache-control': 'no-store' }));

  r.use('/api/*', async (c, next) => {
    const auth = c.req.header('authorization') ?? '';
    const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    if (!token || !safeEqual(token, cfg.adminToken)) return c.json({ error: 'unauthorized' }, 401);
    await next();
  });

  r.route('/api', userAdmin(users, leases));
  r.route('/api/leases', leaseAdmin(leases));
  r.route('/api/names', nameAdmin(names));
  r.route('/api/proxies', proxyAdmin(pool, leases, checker, names));

  // ---- keys ---------------------------------------------------------------
  r.get('/api/keys', async (c) => c.json(await store.snapshot()));

  r.post('/api/keys', async (c) => {
    const body = await c.req.json().catch(() => null);
    const items: KeyInput[] = Array.isArray(body?.keys) ? body.keys : body ? [body] : [];
    if (!items.length) return c.json({ error: 'expected {key, ...} or {keys: [...]}' }, 400);
    const out = await store.addKeys(items);
    return c.json(out, out.errors.length && !out.added.length ? 400 : 200);
  });

  r.patch('/api/keys/:id', async (c) => {
    const p: KeyInput = (await c.req.json().catch(() => ({}))) ?? {};
    if (p.limits !== undefined && !validLimits(p.limits)) return c.json({ error: 'invalid limits' }, 400);
    const ok = await store.updateKey(Number(c.req.param('id')), p);
    return c.json(ok ? { ok } : { error: 'not found' }, ok ? 200 : 404);
  });

  r.delete('/api/keys/:id', async (c) => {
    const ok = await store.deleteKey(Number(c.req.param('id')));
    return c.json({ ok }, ok ? 200 : 404);
  });

  r.post('/api/keys/:id/reset', async (c) => {
    const ok = await store.reset(Number(c.req.param('id')));
    return c.json(ok ? { ok } : { error: 'not found' }, ok ? 200 : 404);
  });

  /** Check a key with a models.list call (does not use generation quota). */
  r.post('/api/keys/:id/test', async (c) => {
    const k = await store.getKey(Number(c.req.param('id')));
    if (!k) return c.json({ error: 'not found' }, 404);
    try {
      const url = `${cfg.upstreamBase}/v1beta/models?pageSize=1`;
      const init = {
        headers: { 'x-goog-api-key': k.apiKey },
        signal: AbortSignal.timeout(15_000),
      };
      const res = await fetch(url, init);
      const text = await res.text();
      if (res.ok) {
        await store.clearInvalid(k.id);
        return c.json({ ok: true, status: res.status });
      }
      return c.json({ ok: false, status: res.status, body: text.slice(0, 500) });
    } catch {
      return c.json({ ok: false, error: 'Could not reach Gemini' });
    }
  });

  // ---- clients ------------------------------------------------------------
  r.get('/api/clients', async (c) => c.json(await clients.list()));

  r.post('/api/clients', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const name = typeof b?.name === 'string' ? b.name.trim() : '';
    if (!name) return c.json({ error: 'name required' }, 400);
    const rpm = b.rpm == null || b.rpm === '' ? null : Number(b.rpm);
    return c.json(await clients.create(name, rpm));
  });

  r.patch('/api/clients/:id', async (c) => {
    const b = await c.req.json().catch(() => ({}));
    const ok = await clients.update(Number(c.req.param('id')), {
      name: b.name,
      rpm: b.rpm === undefined ? undefined : b.rpm === null || b.rpm === '' ? null : Number(b.rpm),
      enabled: b.enabled,
    });
    return c.json({ ok }, ok ? 200 : 404);
  });

  r.get('/api/clients/:id/token', async (c) => {
    const token = await clients.reveal(Number(c.req.param('id')));
    if (!token) return c.json({ error: 'Token not stored for this client (created before tokens were saved). Use "New token".' }, 404);
    return c.json({ token });
  });

  r.post('/api/clients/:id/regenerate', async (c) => {
    const token = await clients.regenerate(Number(c.req.param('id')));
    return token ? c.json({ token }) : c.json({ error: 'not found' }, 404);
  });

  r.delete('/api/clients/:id', async (c) => {
    const ok = await clients.remove(Number(c.req.param('id')));
    return c.json({ ok }, ok ? 200 : 404);
  });

  // ---- usage --------------------------------------------------------------
  r.get('/api/usage', async (c) => c.json(await store.usageReport(c.req.query('day') || pacificDay())));

  return r;
}
