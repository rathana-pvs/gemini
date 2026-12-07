import type { Config } from './config.js';
import type { Db } from './db.js';
import { newLeaseId, newLeaseSecret, sha256, type Vault } from './crypto.js';

export type EndReason = 'released' | 'swapped' | 'revoked' | 'proxy_disabled' | 'proxy_removed' | 'source_removed' | 'user_removed';

/** Proxy time one user held in a period, per proxy. Leases sharing a proxy are merged, so overlaps count once. */
export interface ProxyHours {
  user: { id: number; name: string };
  ms: number;
  leases: number;
  proxies: { id: number | null; label: string | null; country_code: string | null; ms: number; leases: number }[];
}

export interface LeaseRequest {
  userId: number;
  deviceId: number;
  profileId: string;
  country?: string | null;
  /** Named mode: any free name of this city (such as NY). Never falls back to another city. */
  city?: string | null;
  /** Named mode: this name (such as NY-2). */
  name?: string | null;
}

export class LeaseError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 503, message: string) {
    super(message);
  }
}

const ATTEMPTS = 5;

/** A proxy's exit location from its last health check, or null when it was never located. */
function location(r: any) {
  const h = r.health && typeof r.health === 'object' ? r.health : null;
  if (!h?.exit_ip && !h?.timezone) return null;
  return {
    exit_ip: h.exit_ip ?? null,
    country_code: h.country_code ?? r.country_code ?? null,
    city: h.city ?? null,
    timezone: h.timezone ?? null,
    checked_at: r.checked_at ? Number(r.checked_at) : null,
  };
}
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === '23505';

const LEASE_COLUMNS = `l.id, l.proxy_id, l.user_id, l.device_id, l.profile_id, l.secret_enc, l.state,
  l.started_at, l.ended_at, l.end_reason, p.country_code, p.label as proxy_label, p.url_enc, p.health, p.checked_at,
  p.name, p.name_city, p.enabled as proxy_enabled, p.missing_since`;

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
    /** Why a user cannot take a named proxy (in use, down, resting), for a clear answer; see NamedProxies.whyNot. */
    private readonly whyNotName?: (userId: number, name: string) => Promise<{ status: 400 | 404 | 409; message: string } | null>,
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
      // Where the proxy exits, from the server's last check of it, so the device needn't look it up through the relay.
      // A named proxy shows its name and place, never its IP.
      location: active ? location(r) : null,
      // Named proxies log in with their name: it stays the same when the server puts a new upstream behind it.
      proxy: active && this.cfg.relayHost
        ? { type: 'socks5', host: this.cfg.relayHost, port: this.cfg.relayPort, username: r.name ?? r.id, password }
        : null,
    };
    if (r.name) {
      out.name = r.name;
      out.city = r.name_city;
      const grade = r.health?.grade;
      out.down = active && (!r.proxy_enabled || r.missing_since != null || grade === 'dead' || grade === 'timeout');
      if (out.location) delete (out.location as Record<string, unknown>).exit_ip;
    }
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
   * A user at their proxy limit (gkr_users.max_proxies) only gets places on proxies they already hold.
   */
  private async takeProxy(req: LeaseRequest, excludeProxyId: number | null): Promise<number | null> {
    const now = Date.now();
    const [row] = await this.db.query(
      `with cap as (
         select u.max_proxies is null
           or (select count(*) from gkr_proxies h where h.holder_user_id = u.id) < u.max_proxies as room
         from gkr_users u where u.id = $1
       ), pick as (
         select p.id from gkr_proxies p join gkr_proxy_sources s on s.id = p.source_id
         where p.enabled and s.enabled and p.missing_since is null
           and coalesce(p.health->>'grade', 'untested') not in ('dead', 'timeout')
           and ($2::text is null or upper(p.country_code) = upper($2::text))
           and ($3::bigint is null or p.id <> $3::bigint)
           and ($6::text is null or p.name_city = $6::text)
           and ($7::text is null or p.name = $7::text)
           -- Auto mode gives each request a name the user doesn't hold yet (the client shares names among its own accounts).
           and not ($6::text is not null and $7::text is null and p.holder_user_id is not distinct from $1::bigint)
           and ((p.holder_user_id is null and p.holder_count = 0 and (p.lease_cooling_until <= $4 or p.last_user_id = $1)
                 and coalesce((select room from cap), false))
             or (p.holder_user_id = $1 and p.holder_count < coalesce(s.accounts_per_proxy, $5::int)))
         order by (p.holder_user_id is not distinct from $1::bigint) desc,
           exists (select 1 from gkr_leases h where h.proxy_id = p.id and h.user_id = $1) desc,
           p.priority desc, (p.health->>'grade' = 'good') desc, random()
         limit 1
         for update of p skip locked
       )
       update gkr_proxies p set holder_user_id = $1, holder_count = p.holder_count + 1
       from pick where p.id = pick.id returning p.id, p.holder_count`,
      [req.userId, req.country ?? null, excludeProxyId, now, await this.accountsPerProxy(), req.city ?? null, req.name ?? null],
    );
    if (!row) return null;
    const proxyId = Number(row.id);
    // A newly taken proxy: two requests at once may both have seen room under the limit. The one that
    // finds the user over it puts the proxy back untouched (no rest), so the limit holds.
    if (Number(row.holder_count) === 1) {
      const limit = await this.proxyLimit(req.userId);
      if (limit.max != null && limit.held > limit.max) {
        await this.db.query(
          `update gkr_proxies set holder_count = greatest(holder_count - 1, 0),
             holder_user_id = case when holder_count - 1 <= 0 then null else holder_user_id end
           where id = $1`,
          [proxyId],
        );
        return null;
      }
    }
    return proxyId;
  }

  /** How many proxies a user holds now, and the most they may hold (null: no limit). */
  async proxyLimit(userId: number): Promise<{ held: number; max: number | null }> {
    const [r] = await this.db.query(
      `select u.max_proxies, (select count(*) from gkr_proxies h where h.holder_user_id = u.id) as held
       from gkr_users u where u.id = $1`,
      [userId],
    );
    return { held: Number(r?.held ?? 0), max: r?.max_proxies == null ? null : Number(r.max_proxies) };
  }

  /** The error for a lease that found no proxy: the user's limit when they are at it, else no free proxy. */
  private async noProxy(userId: number, fallback: string): Promise<LeaseError> {
    const { held, max } = await this.proxyLimit(userId);
    if (max != null && held >= max) {
      return new LeaseError(409, `You can hold ${max} ${max === 1 ? 'proxy' : 'proxies'} at a time and already hold ${held}. Return one, or ask the admin for a higher limit.`);
    }
    return new LeaseError(503, fallback);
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
    if (existing) {
      // A profile asking for a particular name or city while it holds another must release that one first.
      if ((req.name && existing.name !== req.name) || (req.city && existing.name_city !== req.city)) {
        throw new LeaseError(409, `This profile already uses ${existing.name ?? 'a proxy'}. Release it first.`);
      }
      return { created: false, lease: this.view(existing) };
    }
    if (req.name && this.whyNotName) {
      const why = await this.whyNotName(req.userId, req.name);
      if (why) throw new LeaseError(why.status, why.message);
    }
    const id = await this.claimWithRetry(req, null);
    if (!id) {
      const raced = await this.activeForProfile(req.deviceId, req.profileId);
      if (raced) return { created: false, lease: this.view(raced) };
      const what = req.name ?? req.city ?? req.country?.toUpperCase();
      throw await this.noProxy(req.userId, what ? `No free proxy in ${what}` : 'No free proxy is available');
    }
    await this.event(id, 'leased', { device_id: req.deviceId, profile_id: req.profileId, country: req.country ?? null, city: req.city ?? null, name: req.name ?? null });
    return { created: true, lease: this.view(await this.row(id)) };
  }

  private async owned(id: string, userId: number) {
    const r = await this.row(id);
    if (!r || Number(r.user_id) !== userId) throw new LeaseError(404, 'Lease not found');
    return r;
  }

  /** Which of these lease ids belong to the user (active or ended). */
  async heldBy(userId: number, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.query(`select id from gkr_leases where user_id = $1 and id = any(string_to_array($2, ','))`, [userId, ids.join(',')]);
    return rows.map((r: any) => r.id as string);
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
    // A named proxy swaps to another free name of the same city, never another city.
    const req: LeaseRequest = r.name_city
      ? { userId, deviceId: Number(r.device_id), profileId: r.profile_id, city: r.name_city }
      : { userId, deviceId: Number(r.device_id), profileId: r.profile_id, country: country === undefined ? r.country_code : country };
    // End first so the profile slot is free; the old proxy is excluded from the new pick.
    await this.end(id, 'released', 'swapped');
    const next = await this.claimWithRetry(req, r.proxy_id == null ? null : Number(r.proxy_id));
    if (!next) {
      const error = await this.noProxy(userId, 'No other free proxy is available.');
      throw new LeaseError(error.status, error.message + ' The old proxy was released.');
    }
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

  /** Admin: end every active lease of a user (for example when they stop paying). The user stays enabled. */
  async revokeForUser(userId: number, note?: string) {
    const rows = await this.db.query(`select id from gkr_leases where user_id = $1 and state = 'active'`, [userId]);
    for (const r of rows) await this.end(r.id, 'revoked', 'revoked', note ? { note, all: true } : { all: true });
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

  /**
   * Proxy time per user between `from` and `to` (epoch ms), for billing. Each lease counts from its start to its
   * end (or now), cut to the period; leases of one user on one proxy are merged first, so profiles sharing a
   * proxy are billed once. A lease whose proxy was deleted counts on its own.
   */
  async proxyHours(filter: { from: number; to: number; userId?: number }): Promise<ProxyHours[]> {
    const rows = await this.db.query(
      `with iv as (
         select l.user_id, l.proxy_id, coalesce(l.proxy_id::text, l.id) as k,
           greatest(l.started_at, $1::bigint) as s, least(coalesce(l.ended_at, $3::bigint), $2::bigint) as e
         from gkr_leases l
         where l.started_at < $2::bigint and coalesce(l.ended_at, $3::bigint) > $1::bigint
           and ($4::bigint is null or l.user_id = $4::bigint)
       ), marked as (
         select iv.*, case when s <= max(e) over (partition by user_id, k order by s, e
           rows between unbounded preceding and 1 preceding) then 0 else 1 end as starts
         from iv where e > s
       ), grouped as (
         select marked.*, sum(starts) over (partition by user_id, k order by s, e rows unbounded preceding) as g from marked
       ), merged as (
         select user_id, k, min(proxy_id) as proxy_id, max(e) - min(s) as ms, count(*) as leases
         from grouped group by user_id, k, g
       )
       select m.user_id, u.name as user_name, m.proxy_id, p.label, p.country_code,
         sum(m.ms) as ms, sum(m.leases) as leases
       from merged m join gkr_users u on u.id = m.user_id left join gkr_proxies p on p.id = m.proxy_id
       group by m.user_id, u.name, m.k, m.proxy_id, p.label, p.country_code
       order by m.user_id, ms desc`,
      [filter.from, filter.to, Math.min(Date.now(), filter.to), filter.userId ?? null],
    );
    const byUser = new Map<number, ProxyHours>();
    for (const r of rows as any[]) {
      const id = Number(r.user_id);
      let u = byUser.get(id);
      if (!u) byUser.set(id, (u = { user: { id, name: r.user_name }, ms: 0, leases: 0, proxies: [] }));
      const ms = Number(r.ms), leases = Number(r.leases);
      u.ms += ms;
      u.leases += leases;
      u.proxies.push({ id: r.proxy_id == null ? null : Number(r.proxy_id), label: r.label ?? null, country_code: r.country_code ?? null, ms, leases });
    }
    return [...byUser.values()].sort((a, b) => b.ms - a.ms);
  }

  async events(id: string) {
    const rows = await this.db.query('select at, kind, detail from gkr_lease_events where lease_id = $1 order by at, id', [id]);
    return rows.map((r: any) => ({ at: Number(r.at), kind: r.kind, detail: r.detail }));
  }
}
