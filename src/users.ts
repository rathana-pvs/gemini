import type { Db } from './db.js';
import { newDeviceToken, newEnrollmentCode, sha256 } from './crypto.js';
import type { ClientRegistry } from './clients.js';
import { currentInventory, REPORT_STALE_MS, type Inventory } from './inventory.js';

export const DEFAULT_ENROLLMENT_HOURS = 24;
export const MAX_ENROLLMENT_HOURS = 24 * 30;
/** How often a device's last-seen time is written. Requests in between only update memory. */
const SEEN_WRITE_MS = 60_000;

export interface UserPatch {
  name?: string;
  email?: string | null;
  enabled?: boolean;
  /** Most proxies the user may hold at once; null removes the limit. */
  maxProxies?: number | null;
}

const num = (v: unknown) => (v == null ? null : Number(v));

/**
 * Customers and their devices. A device is an anti_bot_browser install; it signs in with a `dv-…`
 * token that is stored only as a hash (on its linked gkr_clients row), so the server can never show it again.
 */
export class UserDirectory {
  private seenWritten = new Map<number, number>();

  constructor(
    private readonly db: Db,
    private readonly clients: ClientRegistry,
  ) {}

  // ---- users --------------------------------------------------------------
  async listUsers(day: string) {
    const rows = await this.db.query(
      `select u.id, u.name, u.email, u.enabled, u.created_at, u.max_proxies,
         (select count(*) from gkr_devices d where d.user_id = u.id) as devices,
         (select count(*) from gkr_proxies h where h.holder_user_id = u.id) as proxies,
         (select count(*) from gkr_leases l where l.user_id = u.id and l.state = 'active') as leases,
         coalesce((select sum(g.requests) from gkr_usage g join gkr_devices d on d.client_id = g.client_id
                   where d.user_id = u.id and g.day = $1), 0) as requests,
         coalesce((select sum(g.tokens) from gkr_usage g join gkr_devices d on d.client_id = g.client_id
                   where d.user_id = u.id and g.day = $1), 0) as tokens
       from gkr_users u order by u.id`,
      [day],
    );
    // Phones and accounts come from each PC's latest report, read against the leases active now.
    const totals = new Map<number, { phones: number; accounts: number }>();
    for (const d of await this.listDevices(day)) {
      const t = totals.get(d.user_id) ?? { phones: 0, accounts: 0 };
      if (d.inventory) {
        t.phones += d.inventory.phones.length;
        t.accounts += d.inventory.accounts.browser + d.inventory.accounts.phone;
      }
      totals.set(d.user_id, t);
    }
    return rows.map((r: any) => ({
      id: Number(r.id),
      name: r.name,
      email: r.email,
      enabled: !!r.enabled,
      created_at: Number(r.created_at),
      devices: Number(r.devices),
      phones: totals.get(Number(r.id))?.phones ?? 0,
      accounts: totals.get(Number(r.id))?.accounts ?? 0,
      proxies: { held: Number(r.proxies), max: num(r.max_proxies) },
      leases: Number(r.leases),
      today: { requests: Number(r.requests), tokens: Number(r.tokens) },
    }));
  }

  async getUser(id: number) {
    const [r] = await this.db.query('select id, name, email, enabled from gkr_users where id = $1', [id]);
    return r ? { id: Number(r.id), name: r.name as string, email: r.email as string | null, enabled: !!r.enabled } : null;
  }

  async createUser(name: string, email: string | null): Promise<number> {
    const [r] = await this.db.query(
      'insert into gkr_users (name, email, enabled, created_at) values ($1, $2, true, $3) returning id',
      [name, email, Date.now()],
    );
    return Number(r.id);
  }

  async updateUser(id: number, patch: UserPatch): Promise<boolean> {
    const rows = await this.db.query(
      `update gkr_users set name = coalesce($2, name),
         email = case when $3::boolean then $4 else email end,
         enabled = coalesce($5::boolean, enabled),
         max_proxies = case when $6::boolean then $7::int else max_proxies end
       where id = $1 returning id`,
      [id, patch.name ?? null, patch.email !== undefined, patch.email ?? null, patch.enabled ?? null,
        patch.maxProxies !== undefined, patch.maxProxies ?? null],
    );
    this.clients.invalidate();
    return rows.length > 0;
  }

  /** Deletes the user, their devices and the devices' tokens. Past usage rows stay for the record. */
  async removeUser(id: number): Promise<boolean> {
    await this.db.query(
      'delete from gkr_clients where id in (select client_id from gkr_devices where user_id = $1)',
      [id],
    );
    const rows = await this.db.query('delete from gkr_users where id = $1 returning id', [id]);
    this.clients.invalidate();
    return rows.length > 0;
  }

  // ---- enrollment ---------------------------------------------------------
  async createEnrollment(userId: number, hours: number): Promise<{ code: string; expires_at: number }> {
    const code = newEnrollmentCode();
    const now = Date.now();
    const expires_at = now + hours * 3_600_000;
    await this.db.query(
      'insert into gkr_enrollments (code_hash, user_id, expires_at, created_at) values ($1, $2, $3, $4)',
      [sha256(code), userId, expires_at, now],
    );
    return { code, expires_at };
  }

  /**
   * Trade a one-time code for a device token. The same PC enrolling again under the same user
   * (a reinstall) keeps its device record and gets a new token; the old token stops working.
   */
  async enroll(code: string, pcId: string, name: string, ip: string | null) {
    const now = Date.now();
    const [claim] = await this.db.query(
      `update gkr_enrollments set used_at = $2
       where code_hash = $1 and used_at is null and expires_at > $2
         and exists (select 1 from gkr_users u where u.id = user_id and u.enabled)
       returning user_id`,
      [sha256(code), now],
    );
    if (!claim) return null;
    const userId = Number(claim.user_id);
    const token = newDeviceToken();

    const [existing] = await this.db.query(
      'select id, client_id from gkr_devices where user_id = $1 and pc_id = $2',
      [userId, pcId],
    );
    let deviceId: number;
    if (existing) {
      deviceId = Number(existing.id);
      await this.db.query('update gkr_clients set token_hash = $2, name = $3, enabled = true where id = $1', [
        existing.client_id, sha256(token), name,
      ]);
      await this.db.query('update gkr_devices set last_seen_at = $2, last_ip = $3 where id = $1', [deviceId, now, ip]);
    } else {
      const [client] = await this.db.query(
        `insert into gkr_clients (name, token_hash, token_enc, rpm, enabled, created_at)
         values ($1, $2, null, null, true, $3) returning id`,
        [name, sha256(token), now],
      );
      const [device] = await this.db.query(
        `insert into gkr_devices (user_id, client_id, pc_id, last_seen_at, last_ip, created_at)
         values ($1, $2, $3, $4, $5, $4) returning id`,
        [userId, client.id, pcId, now, ip],
      );
      deviceId = Number(device.id);
    }
    await this.db.query('update gkr_enrollments set device_id = $2 where code_hash = $1', [sha256(code), deviceId]);
    this.clients.invalidate();
    return { token, device_id: deviceId, user_id: userId };
  }

  // ---- devices ------------------------------------------------------------
  async listDevices(day: string, userId?: number) {
    const rows = await this.db.query(
      `select d.id, d.user_id, u.name as user_name, d.pc_id, c.name, c.enabled, c.rpm,
         d.last_seen_at, d.last_ip, d.created_at, d.inventory, d.inventory_at,
         coalesce((select sum(g.requests) from gkr_usage g where g.client_id = d.client_id and g.day = $1), 0) as requests,
         coalesce((select sum(g.tokens) from gkr_usage g where g.client_id = d.client_id and g.day = $1), 0) as tokens
       from gkr_devices d join gkr_clients c on c.id = d.client_id join gkr_users u on u.id = d.user_id
       where $2::bigint is null or d.user_id = $2
       order by d.user_id, d.id`,
      [day, userId ?? null],
    );
    const active = await this.activeLeases(rows.map((r: any) => Number(r.user_id)));
    const now = Date.now();
    return rows.map((r: any) => ({
      id: Number(r.id),
      user_id: Number(r.user_id),
      user_name: r.user_name,
      pc_id: r.pc_id,
      name: r.name,
      enabled: !!r.enabled,
      rpm: num(r.rpm),
      last_seen_at: Number(r.last_seen_at),
      last_ip: r.last_ip,
      created_at: Number(r.created_at),
      today: { requests: Number(r.requests), tokens: Number(r.tokens) },
      inventory: r.inventory ? currentInventory(r.inventory as Inventory, active) : null,
      inventory_at: Number(r.inventory_at) || null,
      // No report for a while: the app is closed, or too old to report. What it last said may be out of date.
      inventory_stale: !!r.inventory && now - Number(r.inventory_at) > REPORT_STALE_MS,
    }));
  }

  /** Active leases of these users, with the name of the proxy each is on (null when unnamed). */
  private async activeLeases(userIds: number[]): Promise<Map<string, string | null>> {
    if (!userIds.length) return new Map();
    const rows = await this.db.query(
      `select l.id, p.name from gkr_leases l left join gkr_proxies p on p.id = l.proxy_id
       where l.state = 'active' and l.user_id = any($1::bigint[])`,
      [[...new Set(userIds)]],
    );
    return new Map(rows.map((r: any) => [r.id as string, (r.name as string | null) ?? null]));
  }

  /** Forget a PC's report, for one that stopped sending them. The next report brings it back. */
  async clearInventory(deviceId: number): Promise<boolean> {
    const rows = await this.db.query('update gkr_devices set inventory = null, inventory_at = 0 where id = $1 returning id', [deviceId]);
    return rows.length > 0;
  }

  /** Save the PC's latest report of its phones and accounts. */
  async saveInventory(deviceId: number, inventory: Inventory): Promise<void> {
    await this.db.query('update gkr_devices set inventory = $2::text::jsonb, inventory_at = $3 where id = $1', [
      deviceId, JSON.stringify(inventory), Date.now(),
    ]);
  }

  async updateDevice(id: number, patch: { name?: string; enabled?: boolean; rpm?: number | null }): Promise<boolean> {
    const rows = await this.db.query(
      `update gkr_clients set name = coalesce($2, name), enabled = coalesce($3::boolean, enabled),
         rpm = case when $4::boolean then $5::int else rpm end
       where id = (select client_id from gkr_devices where id = $1) returning id`,
      [id, patch.name ?? null, patch.enabled ?? null, patch.rpm !== undefined, patch.rpm ?? null],
    );
    this.clients.invalidate();
    return rows.length > 0;
  }

  async removeDevice(id: number): Promise<boolean> {
    const rows = await this.db.query(
      'delete from gkr_clients where id = (select client_id from gkr_devices where id = $1) returning id',
      [id],
    );
    this.clients.invalidate();
    return rows.length > 0;
  }

  /** What a device sees about itself. */
  async me(deviceId: number) {
    const [r] = await this.db.query(
      `select d.id, d.pc_id, c.name, c.rpm, u.id as user_id, u.name as user_name, u.max_proxies,
         (select count(*) from gkr_proxies h where h.holder_user_id = u.id) as proxies
       from gkr_devices d join gkr_clients c on c.id = d.client_id join gkr_users u on u.id = d.user_id
       where d.id = $1`,
      [deviceId],
    );
    if (!r) return null;
    return {
      user: { id: Number(r.user_id), name: r.user_name },
      device: { id: Number(r.id), pc_id: r.pc_id, name: r.name, rpm: num(r.rpm) },
      proxies: { held: Number(r.proxies), max: num(r.max_proxies) },
    };
  }

  /** Record that a device was active. Writes at most once a minute per device per instance. */
  touch(deviceId: number, ip: string | null): void {
    const now = Date.now();
    if (now - (this.seenWritten.get(deviceId) ?? 0) < SEEN_WRITE_MS) return;
    this.seenWritten.set(deviceId, now);
    this.db
      .query('update gkr_devices set last_seen_at = $2, last_ip = coalesce($3, last_ip) where id = $1', [deviceId, now, ip])
      .catch((err) => console.error('[devices] could not record last seen', err));
  }
}
