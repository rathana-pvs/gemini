import type { Config } from './config.js';
import type { Db } from './db.js';
import { newLeaseId, newLeaseSecret, sha256, type Vault } from './crypto.js';

export type EndReason = 'released' | 'swapped' | 'revoked' | 'proxy_disabled' | 'proxy_removed' | 'source_removed' | 'user_removed';

export interface LeaseRequest {
  userId: number;
  deviceId: number;
  profileId: string;
  country?: string | null;
}

export class LeaseError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 503, message: string) {
    super(message);
  }
}

const ATTEMPTS = 5;
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === '23505';

const LEASE_COLUMNS = `l.id, l.proxy_id, l.user_id, l.device_id, l.profile_id, l.secret_enc, l.state,
  l.started_at, l.ended_at, l.end_reason, p.country_code, p.label as proxy_label, p.url_enc`;

/**
 * Proxy leases. A lease puts one device profile on a proxy. A proxy belongs to one user at a time
 * (gkr_proxies.holder_user_id); up to its source's accounts-per-proxy limit of that user's profiles share it.
 * Claims lock the proxy row (for update skip locked), so racing requests never give one proxy to two users.
 */
export class LeaseStore {
  constructor(
    private readonly db: Db,
    private readonly vault: Vault,
    private readonly cfg: Pick<Config, 'leaseCoolingMs' | 'leaseUpstreamCredentials' | 'relayHost' | 'relayPort'>,
    private readonly accountsPerProxy: () => Promise<number> = async () => 1,
  ) {}

  /** What a device gets back: relay login (when the relay is configured), never the upstream unless testing. */
  private view(r: any) {
    const password = this.vault.decrypt(r.secret_enc);
    const active = r.state === 'active';
    const out: Record<string, unknown> = {
      id: r.id,
      state: r.state,
      device_id: r.device_id == null ? null : Number(r.device_id),
      profile_id: r.profile_id,
      country_code: r.country_code ?? null,
      started_at: Number(r.started_at),
      ended_at: r.ended_at == null ? null : Number(r.ended_at),
      end_reason: r.end_reason,
      proxy: active && this.cfg.relayHost
        ? { type: 'socks5', host: this.cfg.relayHost, port: this.cfg.relayPort, username: r.id, password }
        : null,
    };
    if (active && this.cfg.leaseUpstreamCredentials && r.url_enc) out.upstream = this.vault.decrypt(r.url_enc);
    return out;
  }

  private async event(leaseId: string, kind: string, detail: Record<string, unknown> = {}) {
    await this.db.query('insert into gkr_lease_events (lease_id, at, kind, detail) values ($1, $2, $3, $4::text::jsonb)', [
      leaseId, Date.now(), kind, JSON.stringify(detail),
    ]);
  }

  private async activeForProfile(deviceId: number, profileId: string) {
    const [r] = await this.db.query(
      `select ${LEASE_COLUMNS} from gkr_leases l left join gkr_proxies p on p.id = l.proxy_id
       where l.device_id = $1 and l.profile_id = $2 and l.state = 'active'`,
      [deviceId, profileId],
    );
    return r ?? null;
  }

  private async row(id: string) {
    const [r] = await this.db.query(
      `select ${LEASE_COLUMNS} from gkr_leases l left join gkr_proxies p on p.id = l.proxy_id where l.id = $1`,
      [id],
    );
    return r ?? null;
  }

  /**
   * Take a place on a proxy: first one this user already holds with room left, then one they held before,
   * then by priority. The chosen row is locked while its holder and count are set. Null when none qualifies.
   */
  private async takeProxy(req: LeaseRequest, excludeProxyId: number | null): Promise<number | null> {
    const now = Date.now();
    const [row] = await this.db.query(
      `with pick as (
         select p.id from gkr_proxies p join gkr_proxy_sources s on s.id = p.source_id
         where p.enabled and s.enabled and p.missing_since is null
           and coalesce(p.health->>'grade', 'untested') not in ('dead', 'timeout')
           and ($2::text is null or upper(p.country_code) = upper($2::text))
           and ($3::bigint is null or p.id <> $3::bigint)
           and ((p.holder_user_id is null and p.holder_count = 0 and (p.lease_cooling_until <= $4 or p.last_user_id = $1))
             or (p.holder_user_id = $1 and p.holder_count < coalesce(s.accounts_per_proxy, $5::int)))
         order by (p.holder_user_id is not distinct from $1::bigint) desc,
           exists (select 1 from gkr_leases h where h.proxy_id = p.id and h.user_id = $1) desc,
           p.priority desc, random()
         limit 1
         for update of p skip locked
       )
       update gkr_proxies p set holder_user_id = $1, holder_count = p.holder_count + 1
       from pick where p.id = pick.id returning p.id`,
      [req.userId, req.country ?? null, excludeProxyId, now, await this.accountsPerProxy()],
    );
    return row ? Number(row.id) : null;
  }

  /** Give back one place on a proxy. The last place leaving frees it, and it rests before another user can take it. */
  private async giveBack(proxyId: number, userId: number): Promise<void> {
    await this.db.query(
      `update gkr_proxies set holder_count = greatest(holder_count - 1, 0),
         holder_user_id = case when holder_count - 1 <= 0 then null else holder_user_id end,
         lease_cooling_until = case when holder_count - 1 <= 0 then $2 else lease_cooling_until end,
         last_user_id = $3
       where id = $1`,
      [proxyId, Date.now() + this.cfg.leaseCoolingMs, userId],
    );
  }

  /** Take a proxy place and insert the lease. Null when no proxy qualifies. */
  private async claim(req: LeaseRequest, excludeProxyId: number | null): Promise<string | null> {
    const proxyId = await this.takeProxy(req, excludeProxyId);
    if (proxyId == null) return null;
    const id = newLeaseId();
    const secret = newLeaseSecret();
    try {
      await this.db.query(
        `insert into gkr_leases (id, proxy_id, user_id, device_id, profile_id, secret_hash, secret_enc, state, started_at)
         values ($1, $2, $3, $4, $5, $6, $7, 'active', $8)`,
        [id, proxyId, req.userId, req.deviceId, req.profileId, sha256(secret), this.vault.encrypt(secret), Date.now()],
      );
    } catch (e) {
      await this.giveBack(proxyId, req.userId);
      throw e;
    }
    return id;
  }

  private async claimWithRetry(req: LeaseRequest, excludeProxyId: number | null): Promise<string | null> {
    for (let i = 0; i < ATTEMPTS; i++) {
      try {
        return await this.claim(req, excludeProxyId);
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
        // This profile was leased by another request at the same moment.
        if (await this.activeForProfile(req.deviceId, req.profileId)) return null;
      }
    }
    throw new LeaseError(409, 'Proxies are being leased by many requests at once. Try again.');
  }

  /** Lease a proxy for a profile. Asking again for a profile that already has one returns that lease. */
  async lease(req: LeaseRequest): Promise<{ created: boolean; lease: Record<string, unknown> }> {
    const existing = await this.activeForProfile(req.deviceId, req.profileId);
    if (existing) return { created: false, lease: this.view(existing) };
    const id = await this.claimWithRetry(req, null);
    if (!id) {
      const raced = await this.activeForProfile(req.deviceId, req.profileId);
      if (raced) return { created: false, lease: this.view(raced) };
      throw new LeaseError(503, req.country ? `No free proxy in ${req.country.toUpperCase()}` : 'No free proxy is available');
    }
    await this.event(id, 'leased', { device_id: req.deviceId, profile_id: req.profileId, country: req.country ?? null });
    return { created: true, lease: this.view(await this.row(id)) };
  }

  private async owned(id: string, userId: number) {
    const r = await this.row(id);
    if (!r || Number(r.user_id) !== userId) throw new LeaseError(404, 'Lease not found');
    return r;
  }

  async listForUser(userId: number) {
    const rows = await this.db.query(
      `select ${LEASE_COLUMNS} from gkr_leases l left join gkr_proxies p on p.id = l.proxy_id
       where l.user_id = $1 and l.state = 'active' order by l.started_at`,
      [userId],
    );
    return rows.map((r) => this.view(r));
  }

  async getForUser(id: string, userId: number) {
    return this.view(await this.owned(id, userId));
  }

  /** Move a lease to another profile, on this device or another device of the same user. */
  async move(id: string, userId: number, to: { deviceId: number; profileId: string }) {
    const r = await this.owned(id, userId);
    if (r.state !== 'active') throw new LeaseError(409, 'This lease has ended');
    const [device] = await this.db.query('select user_id from gkr_devices where id = $1', [to.deviceId]);
    if (!device || Number(device.user_id) !== userId) throw new LeaseError(404, 'Device not found');
    try {
      await this.db.query(`update gkr_leases set device_id = $2, profile_id = $3 where id = $1 and state = 'active'`, [
        id, to.deviceId, to.profileId,
      ]);
    } catch (e) {
      if (isUniqueViolation(e)) throw new LeaseError(409, 'That profile already has a proxy. Release it first.');
      throw e;
    }
    await this.event(id, 'moved', {
      from: { device_id: r.device_id == null ? null : Number(r.device_id), profile_id: r.profile_id },
      to: { device_id: to.deviceId, profile_id: to.profileId },
    });
    return this.view(await this.row(id));
  }

  /** End an active lease. The proxy cools down so it does not pass straight to another user. */
  private async end(id: string, state: 'released' | 'revoked', reason: EndReason, detail: Record<string, unknown> = {}) {
    const now = Date.now();
    const [r] = await this.db.query(
      `update gkr_leases set state = $2, ended_at = $3, end_reason = $4
       where id = $1 and state = 'active' returning proxy_id, user_id`,
      [id, state, now, reason],
    );
    if (!r) return false;
    if (r.proxy_id != null) await this.giveBack(Number(r.proxy_id), Number(r.user_id));
    await this.event(id, state, { reason, ...detail });
    return true;
  }

  async release(id: string, userId: number) {
    const r = await this.owned(id, userId);
    if (r.state !== 'active') throw new LeaseError(409, 'This lease has ended');
    await this.end(id, 'released', 'released');
  }

  /** Give up this proxy and lease a different one for the same profile (same country unless told otherwise). */
  async swap(id: string, userId: number, country?: string | null) {
    const r = await this.owned(id, userId);
    if (r.state !== 'active') throw new LeaseError(409, 'This lease has ended');
    if (r.device_id == null || !r.profile_id) throw new LeaseError(409, 'Move this lease to a profile before swapping it');
    const req: LeaseRequest = {
      userId, deviceId: Number(r.device_id), profileId: r.profile_id, country: country === undefined ? r.country_code : country,
    };
    // End first so the profile slot is free; the old proxy is excluded from the new pick.
    await this.end(id, 'released', 'swapped');
    const next = await this.claimWithRetry(req, r.proxy_id == null ? null : Number(r.proxy_id));
    if (!next) throw new LeaseError(503, 'No other free proxy is available. The old proxy was released.');
    await this.event(next, 'leased', { device_id: req.deviceId, profile_id: req.profileId, swapped_from: id });
    return this.view(await this.row(next));
  }

  // ---- admin --------------------------------------------------------------
  async revoke(id: string, note?: string) {
    return this.end(id, 'revoked', 'revoked', note ? { note } : {});
  }

  async endForProxy(proxyId: number, reason: 'proxy_disabled' | 'proxy_removed') {
    const rows = await this.db.query(`select id from gkr_leases where proxy_id = $1 and state = 'active'`, [proxyId]);
    for (const r of rows) await this.end(r.id, 'revoked', reason);
    return rows.length;
  }

  async endForSource(sourceId: number) {
    const rows = await this.db.query(
      `select l.id from gkr_leases l join gkr_proxies p on p.id = l.proxy_id where p.source_id = $1 and l.state = 'active'`,
      [sourceId],
    );
    for (const r of rows) await this.end(r.id, 'revoked', 'source_removed');
    return rows.length;
  }

  async endForUser(userId: number) {
    const rows = await this.db.query(`select id from gkr_leases where user_id = $1 and state = 'active'`, [userId]);
    for (const r of rows) await this.end(r.id, 'revoked', 'user_removed');
    return rows.length;
  }

  async adminList(filter: { state?: 'active' | 'ended'; userId?: number; limit?: number }) {
    const rows = await this.db.query(
      `select l.id, l.proxy_id, p.label as proxy_label, p.origin, p.country_code, l.user_id, u.name as user_name,
         l.device_id, c.name as device_name, l.profile_id, l.state, l.started_at, l.ended_at, l.end_reason
       from gkr_leases l
       left join gkr_proxies p on p.id = l.proxy_id
       join gkr_users u on u.id = l.user_id
       left join gkr_devices d on d.id = l.device_id
       left join gkr_clients c on c.id = d.client_id
       where ($1::text is null or ($1 = 'active' and l.state = 'active') or ($1 = 'ended' and l.state <> 'active'))
         and ($2::bigint is null or l.user_id = $2)
       order by l.started_at desc limit $3`,
      [filter.state ?? null, filter.userId ?? null, filter.limit ?? 200],
    );
    return rows.map((r: any) => ({
      id: r.id,
      proxy: r.proxy_id == null ? null : { id: Number(r.proxy_id), label: r.proxy_label, origin: r.origin, country_code: r.country_code },
      user: { id: Number(r.user_id), name: r.user_name },
      device: r.device_id == null ? null : { id: Number(r.device_id), name: r.device_name },
      profile_id: r.profile_id,
      state: r.state,
      started_at: Number(r.started_at),
      ended_at: r.ended_at == null ? null : Number(r.ended_at),
      end_reason: r.end_reason,
    }));
  }

  async events(id: string) {
    const rows = await this.db.query('select at, kind, detail from gkr_lease_events where lease_id = $1 order by at, id', [id]);
    return rows.map((r: any) => ({ at: Number(r.at), kind: r.kind, detail: r.detail }));
  }
}
