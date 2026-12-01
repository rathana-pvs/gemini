import { Client, ProxyAgent } from 'undici';
import { sha256, type Vault } from './crypto.js';
import type { Db } from './db.js';

export function parseProxyUrl(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Enter an HTTP or HTTPS proxy URL');
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Enter a proxy URL with no path, query, or fragment');
  }
  decodeURIComponent(url.username);
  decodeURIComponent(url.password);
  return url;
}

export interface ProxyEndpoint {
  id: number;
  url: URL;
}

export class ProxyPool {
  constructor(private readonly db: Db, private readonly vault: Vault) {}

  async list() {
    const rows = await this.db.query<{
      id: string; label: string; origin: string; enabled: boolean; priority: number;
      cooldown_until: string; last_used_at: string;
    }>('select id, label, origin, enabled, priority, cooldown_until, last_used_at from gkr_proxies order by priority desc, id');
    return rows.map(({ id, cooldown_until, last_used_at, ...row }) => ({
      ...row, id: Number(id), cooldownUntil: Number(cooldown_until), lastUsedAt: Number(last_used_at),
    }));
  }

  async add(entries: Array<{ url: URL; label: string; priority: number }>): Promise<number> {
    const data = entries.map(({ url, label, priority }) => ({
      label, priority, origin: url.origin, url_enc: this.vault.encrypt(url.href), url_hash: sha256(url.href),
    }));
    const rows = await this.db.query(
      `insert into gkr_proxies (label, priority, origin, url_enc, url_hash)
       select label, priority, origin, url_enc, url_hash
       from jsonb_to_recordset($1::jsonb) as p(label text, priority int, origin text, url_enc text, url_hash text)
       on conflict (url_hash) do nothing returning id`, [JSON.stringify(data)],
    );
    return rows.length;
  }

  async update(id: number, patch: { enabled?: boolean; label?: string; priority?: number }): Promise<boolean> {
    const rows = await this.db.query(
      `update gkr_proxies set enabled = coalesce($2::boolean, enabled), label = coalesce($3, label),
       priority = coalesce($4::int, priority),
       cooldown_until = case when $2::boolean is true then 0 else cooldown_until end
       where id = $1 returning id`, [id, patch.enabled ?? null, patch.label ?? null, patch.priority ?? null],
    );
    return rows.length > 0;
  }

  async remove(id: number): Promise<boolean> {
    return (await this.db.query('delete from gkr_proxies where id = $1 returning id', [id])).length > 0;
  }

  async select(): Promise<ProxyEndpoint | null> {
    const [row] = await this.db.query<{ id: string; url_enc: string }>(
      `update gkr_proxies set last_used_at = $1 where id = (
         select id from gkr_proxies where enabled and cooldown_until <= $1
         order by priority desc, last_used_at, id limit 1 for update
       ) returning id, url_enc`, [Date.now()],
    );
    if (!row) return null;
    return { id: Number(row.id), url: new URL(this.vault.decrypt(row.url_enc)) };
  }

  async coolDown(id: number): Promise<void> {
    await this.db.query('update gkr_proxies set cooldown_until = greatest(cooldown_until, $2) where id = $1',
      [id, Date.now() + 30_000]);
  }

  async fetch(endpoint: ProxyEndpoint, url: string, init: RequestInit): Promise<Response> {
    const { origin, username, password } = endpoint.url;
    const credentials = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;
    const agent = new ProxyAgent({
      uri: origin,
      token: username || password ? `Basic ${Buffer.from(credentials).toString('base64')}` : undefined,
      proxyTunnel: true,
      clientFactory: (origin, options) => new Client(origin, { ...options, headersTimeout: 10_000 }),
      proxyTls: { timeout: 10_000 },
      requestTls: { timeout: 10_000 },
    });
    try {
      const options = { ...init, dispatcher: agent, redirect: 'error' as const };
      return await fetch(url, options);
    } finally {
      // Close after the streamed response finishes. Awaiting here would block the stream.
      void agent.close().catch(() => {});
    }
  }
}
