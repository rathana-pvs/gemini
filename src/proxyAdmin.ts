import { Hono } from 'hono';
import { parseProxyUrl, type ProxyPool } from './proxyPool.js';
import { listWebshareProxies } from './webshare.js';

function validPriority(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
}

export function proxyAdmin(pool: ProxyPool, options: { enabled: boolean; webshareApiKey?: string }) {
  const r = new Hono();

  r.get('/', async (c) => c.json({
    routingEnabled: options.enabled, webshareConfigured: Boolean(options.webshareApiKey), proxies: await pool.list(),
  }));

  r.post('/', async (c) => {
    const body = await c.req.json().catch(() => null);
    const label = body?.label ?? '';
    const priority = body?.priority ?? 0;
    if (typeof label !== 'string' || label.length > 100 || !validPriority(priority)) {
      return c.json({ error: 'Enter a label up to 100 characters and a valid integer priority' }, 400);
    }
    let url: URL;
    try {
      url = parseProxyUrl(body?.url);
    } catch {
      return c.json({ error: 'Enter a valid HTTP or HTTPS proxy URL' }, 400);
    }
    const added = await pool.add([{ url, label: label.trim(), priority }]);
    return added ? c.json({ added }, 201) : c.json({ error: 'This proxy is already in the pool' }, 409);
  });

  r.post('/import/webshare', async (c) => {
    if (!options.webshareApiKey) return c.json({ error: 'Set WEBSHARE_API_KEY on the server to import proxies' }, 400);
    let entries;
    try {
      entries = await listWebshareProxies(options.webshareApiKey);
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
    if ((enabled !== undefined && typeof enabled !== 'boolean') ||
        (label !== undefined && (typeof label !== 'string' || label.length > 100)) ||
        (priority !== undefined && !validPriority(priority))) return c.json({ error: 'Invalid proxy settings' }, 400);
    return (await pool.update(id, { enabled, label: label?.trim(), priority }))
      ? c.json({ ok: true }) : c.json({ error: 'Proxy not found' }, 404);
  });

  r.delete('/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id < 1) return c.json({ error: 'Invalid proxy ID' }, 400);
    return (await pool.remove(id)) ? c.json({ ok: true }) : c.json({ error: 'Proxy not found' }, 404);
  });
  return r;
}
