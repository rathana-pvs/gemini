import type { LeaseStore } from './leases.js';
import { Hono } from 'hono';
import { parseProxyUrl, type ProxyPool } from './proxyPool.js';
import { listWebshareProxies } from './webshare.js';

function validPriority(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}

const validId = (id: number): boolean => Number.isSafeInteger(id) && id > 0;
const validLabel = (label: unknown): label is string => typeof label === 'string' && label.length <= 100;
const validApiKey = (key: unknown): key is string =>
  typeof key === 'string' && key.trim().length >= 8 && key.trim().length <= 2048 && !/\s/.test(key.trim());

const validCountry = (v: unknown) => v === null || (typeof v === 'string' && /^[A-Za-z]{2}$/.test(v));

export function proxyAdmin(pool: ProxyPool, leases: LeaseStore, options: { webshareApiKey?: string }) {
  const r = new Hono();

  r.get('/', async (c) => c.json({
    webshareConfigured: Boolean(options.webshareApiKey),
    webshareAccounts: await pool.webshareAccounts.list(), proxies: await pool.list(),
  }));

  r.post('/webshare/accounts', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!validLabel(body?.label ?? '') || !validApiKey(body?.apiKey)) {
      return c.json({ error: 'Enter a label up to 100 characters and a Webshare API key (8–2048 characters, no spaces)' }, 400);
    }
    const id = await pool.webshareAccounts.add((body.label ?? '').trim(), body.apiKey.trim());
    return id ? c.json({ id }, 201) : c.json({ error: 'This Webshare API key is already saved' }, 409);
  });

  r.patch('/webshare/accounts/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json().catch(() => null);
    if (!validId(id) || !body || typeof body !== 'object' || Array.isArray(body) ||
        (body.label !== undefined && !validLabel(body.label)) ||
        (body.apiKey !== undefined && !validApiKey(body.apiKey)) ||
        (body.enabled !== undefined && typeof body.enabled !== 'boolean')) {
      return c.json({ error: 'Invalid Webshare account settings' }, 400);
    }
    try {
      const ok = await pool.webshareAccounts.update(id, {
        label: body.label?.trim(), apiKey: body.apiKey?.trim(), enabled: body.enabled,
      });
      return ok ? c.json({ ok: true }) : c.json({ error: 'Webshare account not found' }, 404);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return c.json({ error: 'This Webshare API key is already saved' }, 409);
      throw error;
    }
  });

  r.delete('/webshare/accounts/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!validId(id)) return c.json({ error: 'Invalid Webshare account ID' }, 400);
    return (await pool.webshareAccounts.remove(id))
      ? c.json({ ok: true }) : c.json({ error: 'Webshare account not found' }, 404);
  });

  r.post('/', async (c) => {
    const body = await c.req.json().catch(() => null);
    const label = body?.label ?? '';
    const priority = body?.priority ?? 0;
    const country = body?.country ?? null;
    if (typeof label !== 'string' || label.length > 100 || !validPriority(priority)) {
      return c.json({ error: 'Enter a label up to 100 characters and a valid integer priority' }, 400);
    }
    if (!validCountry(country === '' ? null : country)) return c.json({ error: 'Enter a two-letter country code, such as US' }, 400);
    let url: URL;
    try {
      url = parseProxyUrl(body?.url);
    } catch {
      return c.json({ error: 'Enter a valid HTTP or HTTPS proxy URL' }, 400);
    }
    const added = await pool.add([{ url, label: label.trim(), priority, countryCode: country || null }]);
    return added ? c.json({ added }, 201) : c.json({ error: 'This proxy is already in the pool' }, 409);
  });

  r.post('/import/webshare', async (c) => {
    const text = await c.req.text();
    let body: { accountId?: unknown } = {};
    try {
      if (text) body = JSON.parse(text);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    } catch {
      return c.json({ error: 'Invalid import request' }, 400);
    }
    let apiKey = options.webshareApiKey;
    if (body.accountId !== undefined) {
      if (typeof body.accountId !== 'number' || !validId(body.accountId)) return c.json({ error: 'Invalid Webshare account ID' }, 400);
      apiKey = await pool.webshareAccounts.keyForImport(body.accountId) ?? undefined;
      if (!apiKey) return c.json({ error: 'Webshare account not found or disabled' }, 404);
    }
    if (!apiKey) return c.json({ error: 'Add a Webshare account and choose it to import proxies' }, 400);
    let entries;
    try {
      entries = await listWebshareProxies(apiKey);
    } catch (error) {
      const message = error instanceof Error && error.message.startsWith('Webshare ')
        ? error.message : 'Could not fetch the Webshare proxy list';
      return c.json({ error: message }, 502);
    }
    const added = await pool.add(entries);
    return c.json({ added, alreadyPresent: entries.length - added });
  });

  r.patch('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id < 1) return c.json({ error: 'Invalid proxy ID' }, 400);
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'Invalid update' }, 400);
    const { enabled, label, priority } = body;
    const country = body.country === '' ? null : body.country;
    if ((enabled !== undefined && typeof enabled !== 'boolean') ||
        (label !== undefined && (typeof label !== 'string' || label.length > 100)) ||
        (priority !== undefined && !validPriority(priority)) ||
        (country !== undefined && !validCountry(country))) return c.json({ error: 'Invalid proxy settings' }, 400);
    if (!(await pool.update(id, { enabled, label: label?.trim(), priority, countryCode: country }))) {
      return c.json({ error: 'Proxy not found' }, 404);
    }
    // A disabled proxy carries no traffic, so whoever held it loses the lease.
    const revoked = enabled === false ? await leases.endForProxy(id, 'proxy_disabled') : 0;
    return c.json({ ok: true, revokedLeases: revoked });
  });

  r.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id < 1) return c.json({ error: 'Invalid proxy ID' }, 400);
    const revoked = await leases.endForProxy(id, 'proxy_removed');
    return (await pool.remove(id)) ? c.json({ ok: true, revokedLeases: revoked }) : c.json({ error: 'Proxy not found' }, 404);
  });
  return r;
}
