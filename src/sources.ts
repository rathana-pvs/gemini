import type { Db } from './db.js';
import { sha256, type Vault } from './crypto.js';

export const PROVIDERS = ['manual', 'webshare'] as const;
export const PROTOCOLS = ['http', 'socks5'] as const;
export type Provider = (typeof PROVIDERS)[number];
export type Protocol = (typeof PROTOCOLS)[number];
export const MAX_ACCOUNTS_PER_PROXY = 20;
const DEFAULT_ACCOUNTS_PER_PROXY = 1;

export interface SourceInput {
  name?: string;
  provider?: Provider;
  protocol?: Protocol;
  accountsPerProxy?: number | null;
  apiKey?: string;
  enabled?: boolean;
}

/**
 * Where proxies come from: a provider account (Webshare, synced through its API) or a manual batch.
 * Each source may set how many profiles of the holding user share one proxy; null follows the global setting.
 */
export class ProxySources {
  constructor(
    private readonly db: Db,
    private readonly vault: Vault,
    private readonly envWebshareKey?: string,
  ) {}

  async accountsPerProxy(): Promise<number> {
    const [row] = await this.db.query("select value from gkr_settings where name = 'accounts_per_proxy'");
    const v = row?.value;
    return Number.isInteger(v) && v >= 1 && v <= MAX_ACCOUNTS_PER_PROXY ? v : DEFAULT_ACCOUNTS_PER_PROXY;
  }

  async setAccountsPerProxy(value: number): Promise<void> {
    await this.db.query(`insert into gkr_settings (name, value) values ('accounts_per_proxy', $1::text::jsonb)
      on conflict (name) do update set value = excluded.value`, [JSON.stringify(value)]);
  }

  /** WEBSHARE_API_KEY from the environment shows up as its own source the first time sources are listed. */
  private async ensureEnvSource(): Promise<void> {
    if (!this.envWebshareKey) return;
    await this.db.query(
      `insert into gkr_proxy_sources (name, provider, protocol, key_enc, key_hash, key_last4, created_at)
       values ('Webshare (server)', 'webshare', 'http', $1, $2, $3, $4) on conflict (key_hash) do nothing`,
      [this.vault.encrypt(this.envWebshareKey), sha256(this.envWebshareKey), this.envWebshareKey.slice(-4), Date.now()],
    );
  }

  async list() {
    await this.ensureEnvSource();
    const rows = await this.db.query(
      `select id, name, provider, protocol, accounts_per_proxy, key_last4, enabled, last_sync_at
       from gkr_proxy_sources order by id`,
    );
    return rows.map((r: any) => ({
      id: Number(r.id),
      name: r.name as string,
      provider: r.provider as Provider,
      protocol: r.protocol as Protocol,
      accountsPerProxy: r.accounts_per_proxy == null ? null : Number(r.accounts_per_proxy),
      last4: r.key_last4 as string | null,
      enabled: !!r.enabled,
      lastSyncAt: Number(r.last_sync_at),
    }));
  }

  async get(id: number) {
    return (await this.list()).find((s) => s.id === id) ?? null;
  }

  /** The source new single proxies go to when none is named: the first manual source, created if needed. */
  async manualSourceId(): Promise<number> {
    const [row] = await this.db.query("select min(id) as id from gkr_proxy_sources where provider = 'manual'");
    if (row?.id != null) return Number(row.id);
    return this.add({ name: 'Manual', provider: 'manual', protocol: 'http' });
  }

  async add(input: SourceInput): Promise<number> {
    const key = input.apiKey?.trim();
    const [row] = await this.db.query(
      `insert into gkr_proxy_sources (name, provider, protocol, accounts_per_proxy, key_enc, key_hash, key_last4, enabled, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, true, $8) returning id`,
      [input.name ?? 'Proxies', input.provider ?? 'manual', input.protocol ?? 'http', input.accountsPerProxy ?? null,
        key ? this.vault.encrypt(key) : null, key ? sha256(key) : null, key ? key.slice(-4) : null, Date.now()],
    );
    return Number(row.id);
  }

  async update(id: number, patch: SourceInput): Promise<boolean> {
    const key = patch.apiKey?.trim();
    const rows = await this.db.query(
      `update gkr_proxy_sources set name = coalesce($2, name), protocol = coalesce($3, protocol),
         accounts_per_proxy = case when $4::boolean then $5::int else accounts_per_proxy end,
         key_enc = coalesce($6, key_enc), key_hash = coalesce($7, key_hash), key_last4 = coalesce($8, key_last4),
         enabled = coalesce($9::boolean, enabled)
       where id = $1 returning id`,
      [id, patch.name ?? null, patch.protocol ?? null, patch.accountsPerProxy !== undefined, patch.accountsPerProxy ?? null,
        key ? this.vault.encrypt(key) : null, key ? sha256(key) : null, key ? key.slice(-4) : null, patch.enabled ?? null],
    );
    return rows.length > 0;
  }

  async apiKey(id: number): Promise<string | null> {
    const [row] = await this.db.query('select key_enc from gkr_proxy_sources where id = $1 and enabled', [id]);
    return row?.key_enc ? this.vault.decrypt(row.key_enc) : null;
  }

  async markSynced(id: number): Promise<void> {
    await this.db.query('update gkr_proxy_sources set last_sync_at = $2 where id = $1', [id, Date.now()]);
  }

  /** Deletes the source and its proxies. End their leases first (LeaseStore.endForSource). */
  async remove(id: number): Promise<boolean> {
    return (await this.db.query('delete from gkr_proxy_sources where id = $1 returning id', [id])).length > 0;
  }
}
