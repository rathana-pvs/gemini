import { sha256, type Vault } from './crypto.js';
import type { Db } from './db.js';
import type { Protocol } from './sources.js';
import { ProxySources } from './sources.js';

const SCHEMES = new Set(['http:', 'https:', 'socks5:', 'socks5h:']);

/** A proxy URL: http, https or socks5, with optional percent-encoded username and password, and nothing else. */
export function parseProxyUrl(value: unknown): URL {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('Enter a proxy URL');
  const url = new URL(value.trim());
  if (!SCHEMES.has(url.protocol)) throw new Error('Use an http, https or socks5 proxy');
  // URL drops a scheme's default port (http://host:80 has port ""); only socks5 has no default.
  if (!url.hostname || (!url.port && url.protocol.startsWith('socks'))) throw new Error('Include the proxy host and port');
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) throw new Error('Enter a proxy URL with no path, query, or fragment');
  decodeURIComponent(url.username);
  decodeURIComponent(url.password);
  if (url.protocol === 'socks5h:') url.protocol = 'socks5:';
  return url;
}

/** What the dashboard may show: scheme, host and port, never credentials. URL.origin is "null" for socks5. */
export const originOf = (url: URL) => `${url.protocol}//${url.hostname}:${proxyPort(url)}`;
/** The proxy's port, including http's 80 and https's 443, which URL leaves out. */
export const proxyPort = (url: URL) => Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
/** De-duplication key. Same as before sources existed, so re-imports still match saved proxies. */
export const proxyHash = (url: URL) => sha256(url.href);

/**
 * Pasted proxy lists, one per line, in the formats providers hand out:
 * scheme://user:pass@host:port, user:pass@host:port, host:port:user:pass, host:port.
 */
export function parsePastedProxies(text: string, protocol: Protocol): { urls: URL[]; invalid: number } {
  const urls: URL[] = [];
  let invalid = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    try {
      let candidate = line;
      if (!/^[a-z0-9+.-]+:\/\//i.test(line)) {
        const parts = line.split(':');
        if (!line.includes('@') && parts.length === 4) {
          const [host, port, user, pass] = parts;
          candidate = `${protocol}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}:${port}`;
        } else {
          candidate = `${protocol}://${line}`;
        }
      }
      urls.push(parseProxyUrl(candidate));
    } catch {
      invalid++;
    }
  }
  return { urls, invalid };
}

export type Grade = 'good' | 'slow' | 'timeout' | 'dead' | 'untested';
export interface Health {
  checked_at: number;
  reachable: boolean;
  connect_ms: number | null;
  download_mbps: number | null;
  upload_mbps: number | null;
  exit_ip: string | null;
  country_code: string | null;
  city: string | null;
  timezone: string | null;
  grade: Exclude<Grade, 'untested'>;
  error: string | null;
}
export type Folder = 'used' | 'available' | 'poor';

export interface PoolEntry { url: URL; label: string; priority: number; countryCode?: string | null }

export class ProxyPool {
  readonly sources: ProxySources;
  constructor(private readonly db: Db, private readonly vault: Vault, envWebshareKey?: string) {
    this.sources = new ProxySources(db, vault, envWebshareKey);
  }

  /** Every proxy with its folder, holder and last check. Folders follow assignments and checks; they are never set by hand. */
  async list() {
    const globalLimit = await this.sources.accountsPerProxy();
    const rows = await this.db.query(
      `select p.id, p.label, p.origin, p.enabled, p.priority, p.country_code, p.source_id, s.name as source_name,
         s.accounts_per_proxy, p.lease_cooling_until, p.holder_user_id, p.holder_count, p.health, p.checked_at,
         p.missing_since, p.name, p.city_code, u.name as user_name,
         coalesce((select json_agg(json_build_object('lease_id', l.id, 'profile_id', l.profile_id,
             'device_id', l.device_id, 'device_name', c.name) order by l.started_at)
           from gkr_leases l left join gkr_devices d on d.id = l.device_id left join gkr_clients c on c.id = d.client_id
           where l.proxy_id = p.id and l.state = 'active'), '[]') as holders
       from gkr_proxies p
       left join gkr_proxy_sources s on s.id = p.source_id
       left join gkr_users u on u.id = p.holder_user_id
       order by p.id`,
    );
    const now = Date.now();
    return rows.map((r: any) => {
      const health: Health | null = typeof r.health === 'string' ? JSON.parse(r.health) : r.health;
      const grade: Grade = health?.grade ?? 'untested';
      const limit = r.accounts_per_proxy == null ? globalLimit : Number(r.accounts_per_proxy);
      const holders = (typeof r.holders === 'string' ? JSON.parse(r.holders) : r.holders) as any[];
      const count = holders.length;
      const missing = r.missing_since != null;
      const poor = !r.enabled || missing || grade === 'dead' || grade === 'timeout';
      const folder: Folder = count ? 'used' : poor ? 'poor' : 'available';
      return {
        id: Number(r.id),
        label: r.label as string,
        origin: r.origin as string,
        enabled: !!r.enabled,
        priority: Number(r.priority),
        countryCode: r.country_code ?? null,
        name: (r.name as string | null) ?? null,
        cityCode: (r.city_code as string | null) ?? null,
        source: r.source_id == null ? null : { id: Number(r.source_id), name: r.source_name as string },
        folder,
        poor,
        missingSince: missing ? Number(r.missing_since) : null,
        leaseCoolingUntil: Number(r.lease_cooling_until),
        resting: !count && Number(r.lease_cooling_until) > now,
        accountsPerProxy: limit,
        room: count > 0 && count < limit && !poor,
        holder: count ? {
          user: { id: Number(r.holder_user_id), name: r.user_name as string },
          profiles: holders.map((h) => ({
            leaseId: h.lease_id as string, profileId: h.profile_id as string | null,
            device: h.device_id == null ? null : { id: Number(h.device_id), name: h.device_name as string },
          })),
        } : null,
        grade,
        health,
      };
    });
  }

  async add(entries: PoolEntry[], sourceId: number): Promise<number> {
    if (!entries.length) return 0;
    const data = entries.map(({ url, label, priority, countryCode }) => ({
      label, priority, origin: originOf(url), url_enc: this.vault.encrypt(url.href), url_hash: proxyHash(url),
      country_code: countryCode ? countryCode.toUpperCase() : null,
    }));
    const rows = await this.db.query(
      `insert into gkr_proxies (label, priority, origin, url_enc, url_hash, country_code, source_id)
       select label, priority, origin, url_enc, url_hash, country_code, $2
       from jsonb_to_recordset($1::text::jsonb) as p(label text, priority int, origin text, url_enc text, url_hash text, country_code text)
       on conflict (url_hash) do nothing returning id`, [JSON.stringify(data), sourceId],
    );
    return rows.length;
  }

  /**
   * After a provider sync: proxies of this source the provider still lists are present again; the rest are
   * marked missing (they move to Poor proxy and are not leased again). Returns how many are missing.
   */
  async markListed(sourceId: number, listed: URL[]): Promise<number> {
    const hashes = listed.map(proxyHash);
    await this.db.query('update gkr_proxies set missing_since = null where source_id = $1 and url_hash = any($2::text[])', [sourceId, hashes]);
    const rows = await this.db.query(
      `update gkr_proxies set missing_since = coalesce(missing_since, $3)
       where source_id = $1 and not (url_hash = any($2::text[])) returning id`,
      [sourceId, hashes, Date.now()],
    );
    return rows.length;
  }

  async update(id: number, patch: { enabled?: boolean; label?: string; priority?: number; countryCode?: string | null; cityCode?: string | null }): Promise<boolean> {
    const rows = await this.db.query(
      `update gkr_proxies set enabled = coalesce($2::boolean, enabled), label = coalesce($3, label),
       priority = coalesce($4::int, priority),
       country_code = case when $5::boolean then $6 else country_code end,
       city_code = case when $7::boolean then $8 else city_code end
       where id = $1 returning id`, [id, patch.enabled ?? null, patch.label ?? null, patch.priority ?? null,
        patch.countryCode !== undefined, patch.countryCode ? patch.countryCode.toUpperCase() : null,
        patch.cityCode !== undefined, patch.cityCode ?? null],
    );
    return rows.length > 0;
  }

  /** Named proxies of a source. */
  async namedIn(sourceId: number): Promise<number[]> {
    const rows = await this.db.query('select id from gkr_proxies where source_id = $1 and name is not null', [sourceId]);
    return rows.map((r: any) => Number(r.id));
  }

  async remove(id: number): Promise<boolean> {
    return (await this.db.query('delete from gkr_proxies where id = $1 returning id', [id])).length > 0;
  }

  /** Decrypted URLs, for health checks only. */
  async urls(ids: number[]): Promise<Array<{ id: number; url: URL }>> {
    const rows = await this.db.query('select id, url_enc from gkr_proxies where id = any($1::bigint[]) order by id', [ids]);
    return rows.map((r: any) => ({ id: Number(r.id), url: new URL(this.vault.decrypt(r.url_enc)) }));
  }

  /** Save a check. A located exit fills in the country when the provider gave none. */
  async saveHealth(id: number, health: Health): Promise<void> {
    await this.db.query(
      'update gkr_proxies set health = $2::text::jsonb, checked_at = $3, country_code = coalesce(country_code, $4) where id = $1',
      [id, JSON.stringify(health), health.checked_at, health.country_code],
    );
  }
}
