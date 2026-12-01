import type { Db } from './db.js';
import { type Vault, newClientToken, sha256 } from './crypto.js';

export interface Client {
  id: number;
  name: string;
  rpm: number | null;
  enabled: boolean;
  /** Set when this client is a registered device; null for legacy gateway tokens. */
  userId: number | null;
  deviceId: number | null;
}

/** How long a serverless instance trusts its cached client list. Revocations apply within this time. */
const CACHE_MS = 10_000;

/** Callers of the gateway. They authenticate with gateway tokens, never with Gemini keys. */
export class ClientRegistry {
  private byHash = new Map<string, Client>();
  private loadedAt = 0;

  constructor(
    private readonly db: Db,
    private readonly vault: Vault,
  ) {}

  private async ensure(): Promise<void> {
    if (Date.now() - this.loadedAt < CACHE_MS) return;
    const rows = await this.db.query(
      `select c.id, c.name, c.token_hash, c.rpm, c.enabled, d.id as device_id, d.user_id, u.enabled as user_enabled
       from gkr_clients c
       left join gkr_devices d on d.client_id = c.id
       left join gkr_users u on u.id = d.user_id`,
    );
    this.byHash = new Map(
      rows.map((r: any) => [
        r.token_hash,
        {
          id: Number(r.id),
          name: r.name,
          rpm: r.rpm == null ? null : Number(r.rpm),
          // A disabled user turns off every one of their devices.
          enabled: !!r.enabled && r.user_enabled !== false,
          userId: r.user_id == null ? null : Number(r.user_id),
          deviceId: r.device_id == null ? null : Number(r.device_id),
        },
      ]),
    );
    this.loadedAt = Date.now();
  }

  invalidate(): void {
    this.loadedAt = 0;
  }

  async authenticate(token: string): Promise<Client | null> {
    await this.ensure();
    const c = this.byHash.get(sha256(token));
    return c && c.enabled ? c : null;
  }

  /** Per-client requests-per-minute limit, counted from the shared event log. */
  async allow(c: Client): Promise<{ ok: true } | { ok: false; retryAfterMs: number }> {
    if (!c.rpm) return { ok: true };
    const now = Date.now();
    const [r] = await this.db.query(
      'select count(*) as n, min(at) as oldest from gkr_events where client_id = $1 and at > $2',
      [c.id, now - 60_000],
    );
    if (Number(r?.n ?? 0) >= c.rpm) return { ok: false, retryAfterMs: Number(r.oldest) + 60_000 - now };
    return { ok: true };
  }

  async list() {
    const rows = await this.db.query(
      `select id, name, rpm, enabled, created_at, token_enc is not null as has_token from gkr_clients c
       where not exists (select 1 from gkr_devices d where d.client_id = c.id) order by id`,
    );
    return rows.map((r: any) => ({
      id: Number(r.id),
      name: r.name,
      rpm: r.rpm == null ? null : Number(r.rpm),
      enabled: !!r.enabled,
      created_at: Number(r.created_at),
      has_token: !!r.has_token,
    }));
  }

  async create(name: string, rpm: number | null): Promise<{ id: number; token: string }> {
    const token = newClientToken();
    const [r] = await this.db.query(
      `insert into gkr_clients (name, token_hash, token_enc, rpm, enabled, created_at)
       values ($1, $2, $3, $4, true, $5) returning id`,
      [name, sha256(token), this.vault.encrypt(token), rpm, Date.now()],
    );
    this.invalidate();
    return { id: Number(r.id), token };
  }

  async update(id: number, patch: { name?: string; rpm?: number | null; enabled?: boolean }): Promise<boolean> {
    const rows = await this.db.query(
      `update gkr_clients set
         name    = coalesce($2, name),
         rpm     = case when $3::boolean then $4::int else rpm end,
         enabled = coalesce($5::boolean, enabled)
       where id = $1 returning id`,
      [id, patch.name ?? null, patch.rpm !== undefined, patch.rpm ?? null, patch.enabled ?? null],
    );
    this.invalidate();
    return rows.length > 0;
  }

  /** Decrypt and return a client's token. Null if unknown or created before tokens were stored. */
  async reveal(id: number): Promise<string | null> {
    const [r] = await this.db.query('select token_enc from gkr_clients where id = $1', [id]);
    if (!r?.token_enc) return null;
    try {
      return this.vault.decrypt(r.token_enc);
    } catch {
      return null;
    }
  }

  /** Issue a new token for a client; the old one stops working (other instances within CACHE_MS). */
  async regenerate(id: number): Promise<string | null> {
    const token = newClientToken();
    const rows = await this.db.query(
      'update gkr_clients set token_hash = $2, token_enc = $3 where id = $1 returning id',
      [id, sha256(token), this.vault.encrypt(token)],
    );
    this.invalidate();
    return rows.length ? token : null;
  }

  async remove(id: number): Promise<boolean> {
    const rows = await this.db.query('delete from gkr_clients where id = $1 returning id', [id]);
    this.invalidate();
    return rows.length > 0;
  }
}
