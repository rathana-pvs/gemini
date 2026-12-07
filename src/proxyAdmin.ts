import { Hono, type Context } from 'hono';
import type { LeaseStore } from './leases.js';
import { parsePastedProxies, parseProxyUrl, type ProxyPool } from './proxyPool.js';
import type { ProxyChecker } from './proxyCheck.js';
import { MAX_ACCOUNTS_PER_PROXY, PROTOCOLS, PROVIDERS, type SourceInput } from './sources.js';
import { listWebshareProxies } from './webshare.js';
import { CITY_CODE, type NamedProxies } from './names.js';

const validPriority = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= -2147483648 && v <= 2147483647;
const validId = (id: number): boolean => Number.isSafeInteger(id) && id > 0;
const validCountry = (v: unknown) => v === null || (typeof v === 'string' && /^[A-Za-z]{2}$/.test(v));
const validLimit = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_ACCOUNTS_PER_PROXY;
const validApiKey = (key: unknown): key is string =>
  typeof key === 'string' && key.trim().length >= 8 && key.trim().length <= 2048 && !/\s/.test(key.trim());
const MAX_IDS = 5000;

const body = async (c: Context) => {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
};
const idList = (v: unknown): v is number[] => Array.isArray(v) && v.length <= MAX_IDS && v.every((x) => validId(x));

/** Source settings from a request body; returns an error message when something is invalid. */
function sourceInput(b: any, creating: boolean): SourceInput | string {
  const out: SourceInput = {};
  if (b.name !== undefined || creating) {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 60) return 'Enter a source name up to 60 characters';
    out.name = b.name.trim();
  }
  if (creating) {
    if (!PROVIDERS.includes(b.provider)) return 'Choose a provider: manual or webshare';
    out.provider = b.provider;
  }
  if (b.protocol !== undefined) {
    if (!PROTOCOLS.includes(b.protocol)) return 'Choose a protocol: http or socks5';
    out.protocol = b.protocol;
  }
  if (b.accountsPerProxy !== undefined) {
    if (b.accountsPerProxy !== null && !validLimit(b.accountsPerProxy)) return `Accounts per proxy must be 1 to ${MAX_ACCOUNTS_PER_PROXY}, or empty to follow the default`;
    out.accountsPerProxy = b.accountsPerProxy;
  }
  if (b.apiKey !== undefined && b.apiKey !== '') {
    if (!validApiKey(b.apiKey)) return 'Enter an API key of 8 to 2048 characters with no spaces';
    out.apiKey = b.apiKey.trim();
  }
  if (creating && out.provider === 'webshare' && !out.apiKey) return 'Enter the Webshare API key';
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') return 'Invalid source settings';
    out.enabled = b.enabled;
  }
  return out;
}

export function proxyAdmin(pool: ProxyPool, leases: LeaseStore, checker: ProxyChecker, names: NamedProxies) {
  const r = new Hono();
  const sources = pool.sources;

  r.get('/', async (c) => {
    const [proxies, list, accountsPerProxy] = await Promise.all([pool.list(), sources.list(), sources.accountsPerProxy()]);
    const counts = (filter: (p: (typeof proxies)[number]) => boolean) => {
      const of = proxies.filter(filter);
      return { total: of.length, used: of.filter((p) => p.folder === 'used').length,
        available: of.filter((p) => p.folder === 'available').length, poor: of.filter((p) => p.folder === 'poor').length,
        room: of.filter((p) => p.room).length };
    };
    return c.json({
      accountsPerProxy,
      totals: counts(() => true),
      sources: list.map((s) => ({ ...s, counts: counts((p) => p.source?.id === s.id) })),
      proxies,
      check: checker.status(),
    });
  });

  r.patch('/settings', async (c) => {
    const b = await body(c);
    if (!b || !validLimit(b.accountsPerProxy)) return c.json({ error: `Accounts per proxy must be 1 to ${MAX_ACCOUNTS_PER_PROXY}` }, 400);
    await sources.setAccountsPerProxy(b.accountsPerProxy);
    return c.json({ ok: true });
  });

  // ---- sources --------------------------------------------------------------
  r.post('/sources', async (c) => {
    const b = await body(c);
    const input = b ? sourceInput(b, true) : 'Invalid source';
    if (typeof input === 'string') return c.json({ error: input }, 400);
    try {
      return c.json({ id: await sources.add(input) }, 201);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return c.json({ error: 'This API key is already saved in another source' }, 409);
      throw error;
    }
  });

  r.patch('/sources/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const b = await body(c);
    const input = b ? sourceInput(b, false) : 'Invalid source settings';
    if (!validId(id)) return c.json({ error: 'Invalid source ID' }, 400);
    if (typeof input === 'string') return c.json({ error: input }, 400);
    try {
      return (await sources.update(id, input)) ? c.json({ ok: true }) : c.json({ error: 'Source not found' }, 404);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return c.json({ error: 'This API key is already saved in another source' }, 409);
      throw error;
    }
  });

  r.delete('/sources/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!validId(id)) return c.json({ error: 'Invalid source ID' }, 400);
    // Names on this source's proxies move to spares elsewhere first; the rest lose their leases.
    // Disabled first, so no name moves onto another proxy of this same source.
    const named = await pool.namedIn(id);
    if (named.length) await sources.update(id, { enabled: false });
    for (const proxyId of named) await names.evacuate(proxyId);
    const revoked = await leases.endForSource(id);
    return (await sources.remove(id)) ? c.json({ ok: true, revokedLeases: revoked }) : c.json({ error: 'Source not found' }, 404);
  });

  /** Webshare: load the plan's proxies, add new ones, and mark those no longer listed as missing. */
  r.post('/sources/:id/sync', async (c) => {
    const id = Number(c.req.param('id'));
    if (!validId(id)) return c.json({ error: 'Invalid source ID' }, 400);
    const source = await sources.get(id);
    if (!source) return c.json({ error: 'Source not found' }, 404);
    if (source.provider !== 'webshare') return c.json({ error: 'Only Webshare sources sync. Paste proxies into this source instead.' }, 400);
    const apiKey = await sources.apiKey(id);
    if (!apiKey) return c.json({ error: 'Enable this source before syncing it' }, 400);
    let listed;
    try {
      listed = await listWebshareProxies(apiKey, source.protocol);
    } catch (error) {
      const message = error instanceof Error && error.message.startsWith('Webshare ') ? error.message : 'Could not fetch the Webshare proxy list';
      return c.json({ error: message }, 502);
    }
    const { entries, mode } = listed;
    const added = await pool.add(entries, id);
    // An empty answer is more likely a plan problem than every proxy gone; keep the pool as it is then.
    const missing = entries.length ? await pool.markListed(id, entries.map((e) => e.url)) : 0;
    await sources.markSynced(id);
    return c.json({ added, alreadyPresent: entries.length - added, found: entries.length, missing, mode });
  });

  /** Manual sources: paste proxies, one per line. */
  r.post('/sources/:id/import', async (c) => {
    const id = Number(c.req.param('id'));
    const b = await body(c);
    if (!validId(id)) return c.json({ error: 'Invalid source ID' }, 400);
    if (!b || typeof b.text !== 'string' || b.text.length > 1_000_000) return c.json({ error: 'Paste proxies, one per line' }, 400);
    const source = await sources.get(id);
    if (!source) return c.json({ error: 'Source not found' }, 404);
    if (source.provider !== 'manual') return c.json({ error: 'This source gets its proxies from its provider. Use Sync instead.' }, 400);
    const { urls, invalid } = parsePastedProxies(b.text, source.protocol);
    if (!urls.length) return c.json({ error: invalid ? 'None of the lines is a proxy this server understands' : 'Paste proxies, one per line' }, 400);
    const country = b.country === undefined || b.country === '' ? null : b.country;
    if (!validCountry(country)) return c.json({ error: 'Enter a two-letter country code, such as US' }, 400);
    const added = await pool.add(urls.map((url) => ({ url, label: '', priority: 0, countryCode: country })), id);
    return c.json({ added, alreadyPresent: urls.length - added, invalid });
  });

  // ---- checks ---------------------------------------------------------------
  r.get('/check', (c) => c.json(checker.status()));

  r.post('/check', async (c) => {
    const b = (await body(c)) ?? {};
    let ids: number[];
    if (b.ids !== undefined) {
      if (!idList(b.ids)) return c.json({ error: 'Send {ids: [...]}, {folder}, {sourceId} or nothing to check every proxy' }, 400);
      ids = b.ids;
    } else {
      const all = await pool.list();
      ids = all.filter((p) => (b.folder === undefined || p.folder === b.folder) && (b.sourceId === undefined || p.source?.id === b.sourceId)).map((p) => p.id);
    }
    if (!ids.length) return c.json({ error: 'No proxies to check' }, 400);
    const run = checker.start(ids);
    if (!run.started) return c.json({ error: 'A check is already running', check: checker.status() }, 409);
    return c.json({ started: true, check: checker.status() }, 202);
  });

  r.post('/:id/check', async (c) => {
    const id = Number(c.req.param('id'));
    if (!validId(id)) return c.json({ error: 'Invalid proxy ID' }, 400);
    const health = await checker.checkOne(id);
    return health ? c.json(health) : c.json({ error: 'Proxy not found' }, 404);
  });

  // ---- proxies --------------------------------------------------------------
  r.post('/', async (c) => {
    const b = await body(c);
    const label = b?.label ?? '';
    const priority = b?.priority ?? 0;
    const country = b?.country === '' ? null : b?.country ?? null;
    if (typeof label !== 'string' || label.length > 100 || !validPriority(priority)) {
      return c.json({ error: 'Enter a label up to 100 characters and a valid integer priority' }, 400);
    }
    if (!validCountry(country)) return c.json({ error: 'Enter a two-letter country code, such as US' }, 400);
    if (b?.sourceId !== undefined && !validId(b.sourceId)) return c.json({ error: 'Invalid source ID' }, 400);
    let url: URL;
    try {
      url = parseProxyUrl(b?.url);
    } catch {
      return c.json({ error: 'Enter a proxy URL such as http://user:pass@host:port or socks5://host:port' }, 400);
    }
    const sourceId = b?.sourceId ?? await sources.manualSourceId();
    if (!(await sources.get(sourceId))) return c.json({ error: 'Source not found' }, 404);
    const added = await pool.add([{ url, label: label.trim(), priority, countryCode: country }], sourceId);
    return added ? c.json({ added }, 201) : c.json({ error: 'This proxy is already in the pool' }, 409);
  });

  /** Bulk actions on selected proxies. */
  r.post('/bulk', async (c) => {
    const b = await body(c);
    if (!b || !idList(b.ids) || !b.ids.length || !['delete', 'disable', 'enable'].includes(b.action)) {
      return c.json({ error: 'Send {ids: [...], action: delete | disable | enable}' }, 400);
    }
    let revoked = 0, changed = 0;
    // Disabled first, so no name moves onto another proxy in this same selection.
    if (b.action !== 'enable') for (const id of b.ids as number[]) await pool.update(id, { enabled: false });
    for (const id of b.ids as number[]) {
      if (b.action !== 'enable') {
        await names.evacuate(id);
        revoked += await leases.endForProxy(id, b.action === 'delete' ? 'proxy_removed' : 'proxy_disabled');
      }
      const ok = b.action === 'delete' ? await pool.remove(id) : await pool.update(id, { enabled: b.action === 'enable' });
      if (ok) changed++;
    }
    return c.json({ ok: true, changed, revokedLeases: revoked });
  });

  r.patch('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!validId(id)) return c.json({ error: 'Invalid proxy ID' }, 400);
    const b = await body(c);
    if (!b) return c.json({ error: 'Invalid update' }, 400);
    const { enabled, label, priority } = b;
    const country = b.country === '' ? null : b.country;
    const cityCode = b.cityCode === '' || b.cityCode === null ? null : typeof b.cityCode === 'string' ? b.cityCode.trim().toUpperCase() : b.cityCode;
    if ((b.cityCode !== undefined && cityCode !== null && !CITY_CODE.test(cityCode)) ||
        (enabled !== undefined && typeof enabled !== 'boolean') ||
        (label !== undefined && (typeof label !== 'string' || label.length > 100)) ||
        (priority !== undefined && !validPriority(priority)) ||
        (country !== undefined && !validCountry(country))) return c.json({ error: 'Invalid proxy settings' }, 400);
    // A named proxy being disabled hands its name to a spare first, so its holder keeps it.
    if (enabled === false) await names.evacuate(id);
    if (!(await pool.update(id, { enabled, label: label?.trim(), priority, countryCode: country, cityCode: b.cityCode === undefined ? undefined : cityCode }))) {
      return c.json({ error: 'Proxy not found' }, 404);
    }
    // A disabled proxy carries no traffic, so whoever held it (with no spare to move to) loses the lease.
    const revoked = enabled === false ? await leases.endForProxy(id, 'proxy_disabled') : 0;
    return c.json({ ok: true, revokedLeases: revoked });
  });

  r.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!validId(id)) return c.json({ error: 'Invalid proxy ID' }, 400);
    await names.evacuate(id);
    const revoked = await leases.endForProxy(id, 'proxy_removed');
    return (await pool.remove(id)) ? c.json({ ok: true, revokedLeases: revoked }) : c.json({ error: 'Proxy not found' }, 404);
  });

  return r;
}
