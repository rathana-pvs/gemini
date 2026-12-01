import { sha256, type Vault } from './crypto.js';
import type { Db } from './db.js';
import { WebshareAccounts } from './webshareAccounts.js';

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

export class ProxyPool {
  readonly webshareAccounts: WebshareAccounts;
  constructor(private readonly db: Db, private readonly vault: Vault) {
    this.webshareAccounts = new WebshareAccounts(db, vault);
  }

  async list() {
    const rows = await this.db.query(
      `select p.id, p.label, p.origin, p.enabled, p.priority, p.cooldown_until, p.last_used_at, p.country_code,
         p.lease_cooling_until, l.id as lease_id, l.profile_id, u.id as user_id, u.name as user_name,
         d.id as device_id, c.name as device_name
       from gkr_proxies p
       left join gkr_leases l on l.proxy_id = p.id and l.state = 'active'
       left join gkr_users u on u.id = l.user_id
       left join gkr_devices d on d.id = l.device_id
       left join gkr_clients c on c.id = d.client_id
       order by p.priority desc, p.id`,
    );
    return rows.map((r: any) => ({
      id: Number(r.id), label: r.label, origin: r.origin, enabled: !!r.enabled, priority: Number(r.priority),
      countryCode: r.country_code ?? null,
      cooldownUntil: Number(r.cooldown_until), lastUsedAt: Number(r.last_used_at),
      leaseCoolingUntil: Number(r.lease_cooling_until),
      holder: r.lease_id == null ? null : {
        leaseId: r.lease_id, profileId: r.profile_id,
        user: { id: Number(r.user_id), name: r.user_name },
        device: r.device_id == null ? null : { id: Number(r.device_id), name: r.device_name },
      },
    }));
  }

  async add(entries: Array<{ url: URL; label: string; priority: number; countryCode?: string | null }>): Promise<number> {
    const data = entries.map(({ url, label, priority, countryCode }) => ({
      label, priority, origin: url.origin, url_enc: this.vault.encrypt(url.href), url_hash: sha256(url.href),
      country_code: countryCode ? countryCode.toUpperCase() : null,
    }));
    const rows = await this.db.query(
      `insert into gkr_proxies (label, priority, origin, url_enc, url_hash, country_code)
       select label, priority, origin, url_enc, url_hash, country_code
       from jsonb_to_recordset($1::jsonb) as p(label text, priority int, origin text, url_enc text, url_hash text, country_code text)
       on conflict (url_hash) do nothing returning id`, [JSON.stringify(data)],
    );
    return rows.length;
  }

  async update(id: number, patch: { enabled?: boolean; label?: string; priority?: number; countryCode?: string | null }): Promise<boolean> {
    const rows = await this.db.query(
      `update gkr_proxies set enabled = coalesce($2::boolean, enabled), label = coalesce($3, label),
       priority = coalesce($4::int, priority),
       cooldown_until = case when $2::boolean is true then 0 else cooldown_until end,
       country_code = case when $5::boolean then $6 else country_code end
       where id = $1 returning id`, [id, patch.enabled ?? null, patch.label ?? null, patch.priority ?? null,
        patch.countryCode !== undefined, patch.countryCode ? patch.countryCode.toUpperCase() : null],
    );
    return rows.length > 0;
  }

  async remove(id: number): Promise<boolean> {
    return (await this.db.query('delete from gkr_proxies where id = $1 returning id', [id])).length > 0;
  }
}
