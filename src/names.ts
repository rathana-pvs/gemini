import type { Db } from './db.js';

/**
 * Named proxies. A name such as NY-2 is permanent and global: everyone who sees it calls it NY-2, and users see
 * only names, never the IP. The name lives on the upstream proxy (gkr_proxies row) currently behind it. When that
 * upstream dies, goes missing, is disabled or the admin asks for a new one, the name moves to a spare proxy of the
 * same city, taking its holder and active leases along, so the user keeps NY-2 and its login. The move waits until
 * the holder has been idle (no relay traffic for `idleMs`), unless the admin forces it. With no spare in the city the
 * name stays down; it never moves to another city.
 *
 * Numbers only go up per city (gkr_name_seq), so a name is never reused.
 */

export const CITY_CODE = /^[A-Z]{2,5}$/;
export const NAME = /^[A-Z]{2,5}-[1-9]\d{0,5}$/;
export const MAX_SPARES = 100;

/** City (as the location lookup spells it) → code. The admin can change and extend it. */
export const DEFAULT_CITY_CODES: Record<string, string> = {
  'New York': 'NY', 'New York City': 'NY', 'Los Angeles': 'LA', 'Chicago': 'CHI', 'Houston': 'HOU', 'Phoenix': 'PHX', 'Philadelphia': 'PHL',
  'San Antonio': 'SAT', 'San Diego': 'SD', 'Dallas': 'DAL', 'San Jose': 'SJ', 'Austin': 'AUS', 'Jacksonville': 'JAX',
  'San Francisco': 'SF', 'Seattle': 'SEA', 'Denver': 'DEN', 'Washington': 'DC', 'Boston': 'BOS', 'Las Vegas': 'LV',
  'Atlanta': 'ATL', 'Miami': 'MIA', 'Ashburn': 'ASH', 'Buffalo': 'BUF', 'Newark': 'EWR', 'Secaucus': 'SEC',
  'Kansas City': 'KC', 'Salt Lake City': 'SLC', 'Minneapolis': 'MSP', 'Detroit': 'DTW', 'Orlando': 'ORL',
  'Toronto': 'TOR', 'Montreal': 'MTL', 'London': 'LON', 'Paris': 'PAR', 'Frankfurt': 'FRA', 'Amsterdam': 'AMS',
  'Madrid': 'MAD', 'Milan': 'MIL', 'Warsaw': 'WAW', 'Stockholm': 'STO', 'Tokyo': 'TYO', 'Osaka': 'OSA',
  'Singapore': 'SG', 'Hong Kong': 'HK', 'Seoul': 'SEL', 'Sydney': 'SYD', 'Mumbai': 'BOM', 'Sao Paulo': 'SAO',
};

export interface NameSettings {
  /** Healthy unnamed proxies kept per city to replace dead ones; only the rest get names automatically. */
  sparesPerCity: number;
  /** Give names to healthy unnamed proxies automatically (beyond the spares). */
  autoName: boolean;
  cityCodes: Record<string, string>;
}
const DEFAULTS: NameSettings = { sparesPerCity: 1, autoName: true, cityCodes: DEFAULT_CITY_CODES };

export class NameError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) {
    super(message);
  }
}

/** A proxy that can carry traffic and was checked good or slow. Needs `p` (gkr_proxies) and `s` (gkr_proxy_sources). */
const HEALTHY = `p.enabled and coalesce(s.enabled, true) and p.missing_since is null
  and coalesce(p.health->>'grade', 'untested') in ('good', 'slow')`;
/** A named proxy that cannot carry traffic. */
export const DOWN = `not (p.enabled and coalesce(s.enabled, true) and p.missing_since is null
  and coalesce(p.health->>'grade', 'untested') not in ('dead', 'timeout'))`;
/** Best first: good before slow, then the quickest to connect. */
const BEST = `(p.health->>'grade' = 'good') desc, coalesce((p.health->>'connect_ms')::int, 999999), p.priority desc, p.id`;
/** The proxy's city code: set by the admin, or from its last check through the city table ($1 as JSON). */
const city = (param: string) => `coalesce(p.city_code, (${param}::text::jsonb) ->> (p.health->>'city'))`;

export interface MoveResult { moved: boolean; reason?: 'not_named' | 'busy' | 'no_spare'; from?: number; to?: number; name?: string; leases?: string[] }

export class NamedProxies {
  constructor(
    private readonly db: Db,
    private readonly cfg: { leaseCoolingMs: number; nameIdleMs: number },
  ) {}

  // ---- settings -------------------------------------------------------------
  async settings(): Promise<NameSettings> {
    const [row] = await this.db.query("select value from gkr_settings where name = 'names'");
    const v = row?.value && typeof row.value === 'object' ? row.value : {};
    return {
      sparesPerCity: Number.isInteger(v.sparesPerCity) && v.sparesPerCity >= 0 && v.sparesPerCity <= MAX_SPARES ? v.sparesPerCity : DEFAULTS.sparesPerCity,
      autoName: typeof v.autoName === 'boolean' ? v.autoName : DEFAULTS.autoName,
      cityCodes: v.cityCodes && typeof v.cityCodes === 'object' ? v.cityCodes : DEFAULTS.cityCodes,
    };
  }

  async saveSettings(patch: Partial<NameSettings>): Promise<NameSettings> {
    const next = { ...(await this.settings()), ...patch };
    await this.db.query(`insert into gkr_settings (name, value) values ('names', $1::text::jsonb)
      on conflict (name) do update set value = excluded.value`, [JSON.stringify(next)]);
    return next;
  }

  private async codes(): Promise<string> {
    return JSON.stringify((await this.settings()).cityCodes);
  }

  // ---- admin: create, delete, replace ----------------------------------------
  /**
   * Give the next name of a city to a healthy unnamed proxy: the one given, or the best free one of that city.
   * An admin giving a proxy explicitly also sets that proxy's city to this one (`pinCity`).
   */
  async create(cityCode: string, proxyId?: number, pinCity = true): Promise<{ id: number; name: string }> {
    if (!CITY_CODE.test(cityCode)) throw new NameError(400, 'A city code is 2 to 5 letters, such as NY');
    if (proxyId != null) {
      const [p] = await this.db.query('select name, holder_user_id from gkr_proxies where id = $1', [proxyId]);
      if (!p) throw new NameError(404, 'Proxy not found');
      if (p.name) throw new NameError(409, `This proxy is already ${p.name}`);
      if (p.holder_user_id != null) throw new NameError(409, 'This proxy is leased without a name. Name it after its lease ends.');
      if (pinCity) await this.db.query('update gkr_proxies set city_code = $2 where id = $1', [proxyId, cityCode]);
    }
    const [row] = await this.db.query(
      `with target as (
         select p.id from gkr_proxies p left join gkr_proxy_sources s on s.id = p.source_id
         where p.name is null and p.holder_user_id is null and p.holder_count = 0 and ${HEALTHY}
           and ${city('$1')} = $2 and ($3::bigint is null or p.id = $3::bigint)
         order by ${BEST} limit 1
         for update of p skip locked
       ), seq as (
         insert into gkr_name_seq (city, last) select $2, 1 from target
         on conflict (city) do update set last = gkr_name_seq.last + 1 returning last
       )
       update gkr_proxies p set name = $2 || '-' || seq.last, name_city = $2, name_created_at = $4,
         auto_name = true, replace_requested_at = null
       from target, seq where p.id = target.id returning p.id, p.name`,
      [await this.codes(), cityCode, proxyId ?? null, Date.now()],
    );
    if (!row) {
      throw new NameError(409, proxyId != null
        ? 'This proxy must be enabled, listed by its provider and checked good or slow before it gets a name'
        : `No healthy unnamed proxy in ${cityCode}. Add or check proxies of that city first.`);
    }
    return { id: Number(row.id), name: row.name };
  }

  /** Delete a name no one holds. Its proxy stays as a spare (automatic naming skips it). The number is not reused. */
  async remove(name: string): Promise<void> {
    const rows = await this.db.query(
      `update gkr_proxies set name = null, name_city = null, name_created_at = null, replace_requested_at = null, auto_name = false
       where name = $1 and holder_count = 0 and holder_user_id is null returning id`,
      [name],
    );
    if (rows.length) return;
    const [p] = await this.db.query('select id from gkr_proxies where name = $1', [name]);
    throw p ? new NameError(409, `${name} is in use. Revoke its leases first.`) : new NameError(404, `No proxy is named ${name}`);
  }

  /**
   * Move a name to a spare proxy of the same city, with its holder and active leases. Without `force` it only
   * happens while the holder is idle. The old proxy rests (cooling) before another user can get it.
   */
  async move(proxyId: number, force = false): Promise<MoveResult> {
    const now = Date.now();
    const [row] = await this.db.query(
      `with old as (
         select p.id, p.name, p.name_city, p.name_created_at, p.holder_user_id, p.holder_count
         from gkr_proxies p
         where p.id = $2 and p.name is not null and ($3::boolean or p.holder_count = 0 or p.traffic_at < $4)
         for update
       ), spare as (
         select p.id from old, gkr_proxies p left join gkr_proxy_sources s on s.id = p.source_id
         where p.name is null and p.id <> old.id and p.holder_count = 0 and p.holder_user_id is null and ${HEALTHY}
           and ${city('$1')} = old.name_city
           and (p.lease_cooling_until <= $5 or p.last_user_id is not distinct from old.holder_user_id)
         order by ${BEST} limit 1
         for update of p skip locked
       ), freed as (
         update gkr_proxies o set name = null, name_city = null, name_created_at = null, replace_requested_at = null,
           holder_user_id = null, holder_count = 0,
           lease_cooling_until = case when old.holder_user_id is not null then $6 else o.lease_cooling_until end,
           last_user_id = coalesce(old.holder_user_id, o.last_user_id)
         from old, spare where o.id = old.id returning o.id
       ), taken as (
         update gkr_proxies n set name = old.name, name_city = old.name_city, name_created_at = old.name_created_at,
           holder_user_id = old.holder_user_id, holder_count = old.holder_count, traffic_at = 0, replace_requested_at = null
         from old, spare where n.id = spare.id returning n.id
       ), moved as (
         update gkr_leases l set proxy_id = spare.id from old, spare
         where l.proxy_id = old.id and l.state = 'active' returning l.id
       )
       select old.id as from_id, old.name, spare.id as to_id,
         (select coalesce(json_agg(id), '[]'::json) from moved) as leases
       from old, spare`,
      [await this.codes(), proxyId, force, now - this.cfg.nameIdleMs, now, now + this.cfg.leaseCoolingMs],
    );
    if (!row) {
      const [p] = await this.db.query('select name, holder_count, traffic_at from gkr_proxies where id = $1', [proxyId]);
      if (!p?.name) return { moved: false, reason: 'not_named' };
      const idle = Number(p.holder_count) === 0 || Number(p.traffic_at) < now - this.cfg.nameIdleMs;
      return { moved: false, reason: force || idle ? 'no_spare' : 'busy', name: p.name };
    }
    const leases = (typeof row.leases === 'string' ? JSON.parse(row.leases) : row.leases) as string[];
    const detail = JSON.stringify({ name: row.name, from_proxy: Number(row.from_id), to_proxy: Number(row.to_id), forced: force });
    for (const id of leases) {
      await this.db.query("insert into gkr_lease_events (lease_id, at, kind, detail) values ($1, $2, 'replaced', $3::text::jsonb)", [id, now, detail]);
    }
    return { moved: true, from: Number(row.from_id), to: Number(row.to_id), name: row.name, leases };
  }

  /**
   * Admin: put a new upstream behind a name. Forced: now, cutting open connections. Otherwise once the holder is
   * idle (by the maintenance loop); a name no one is using moves right away.
   */
  async replace(name: string, force: boolean): Promise<MoveResult & { pending?: boolean }> {
    const [p] = await this.db.query('select id from gkr_proxies where name = $1', [name]);
    if (!p) throw new NameError(404, `No proxy is named ${name}`);
    const out = await this.move(Number(p.id), force);
    if (out.moved || force) return out;
    if (out.reason === 'busy' || out.reason === 'no_spare') {
      await this.db.query('update gkr_proxies set replace_requested_at = $2 where id = $1', [p.id, Date.now()]);
      return { ...out, pending: true };
    }
    return out;
  }

  /** Before a named proxy is disabled or deleted: move its name to a spare now. False when it has no name or no spare. */
  async evacuate(proxyId: number): Promise<boolean> {
    return (await this.move(proxyId, true)).moved;
  }

  // ---- maintenance -----------------------------------------------------------
  /**
   * One pass: move names off proxies that are down or were asked to be replaced (once their holder is idle), then
   * name healthy unnamed proxies beyond each city's spares.
   */
  async maintain(): Promise<{ replaced: MoveResult[]; named: string[]; waiting: string[] }> {
    const replaced: MoveResult[] = [];
    const waiting: string[] = [];
    const due = await this.db.query(
      `select p.id, p.name from gkr_proxies p left join gkr_proxy_sources s on s.id = p.source_id
       where p.name is not null and (${DOWN} or p.replace_requested_at is not null) order by p.id`,
    );
    for (const r of due) {
      const out = await this.move(Number(r.id));
      if (out.moved) replaced.push(out);
      else waiting.push(r.name);
    }

    const named: string[] = [];
    const { autoName, sparesPerCity } = await this.settings();
    if (autoName) {
      const stock = await this.db.query(
        `select p.id, p.auto_name, ${city('$1')} as city from gkr_proxies p left join gkr_proxy_sources s on s.id = p.source_id
         where p.name is null and p.holder_user_id is null and p.holder_count = 0 and ${HEALTHY} and ${city('$1')} is not null
         order by ${BEST}`,
        [await this.codes()],
      );
      const byCity = new Map<string, any[]>();
      for (const r of stock) {
        if (!CITY_CODE.test(r.city)) continue;
        if (!byCity.has(r.city)) byCity.set(r.city, []);
        byCity.get(r.city)!.push(r);
      }
      for (const [code, rows] of byCity) {
        let excess = rows.length - sparesPerCity;
        for (const r of rows) {
          if (excess <= 0) break;
          if (!r.auto_name) continue;
          try {
            named.push((await this.create(code, Number(r.id), false)).name);
            excess--;
          } catch { /* taken or changed meanwhile */ }
        }
      }
    }
    return { replaced, named, waiting };
  }

  // ---- views -----------------------------------------------------------------
  /** Admin: every name with the upstream behind it, a summary per city, and checked cities with no code. */
  async adminList() {
    const codes = await this.codes();
    const now = Date.now();
    const rows = await this.db.query(
      `select p.id, p.name, p.name_city, p.name_created_at, p.origin, p.label, p.holder_user_id, p.holder_count,
         p.traffic_at, p.replace_requested_at, p.lease_cooling_until, p.health->>'grade' as grade, p.health->>'city' as city,
         s.name as source_name, u.name as user_name, ${DOWN} as down
       from gkr_proxies p left join gkr_proxy_sources s on s.id = p.source_id left join gkr_users u on u.id = p.holder_user_id
       where p.name is not null order by p.name_city, split_part(p.name, '-', 2)::int`,
    );
    const stock = await this.db.query(
      `select ${city('$1')} as code, p.health->>'city' as city, (${HEALTHY}) as healthy, count(*) as n
       from gkr_proxies p left join gkr_proxy_sources s on s.id = p.source_id
       where p.name is null and p.holder_user_id is null group by 1, 2, 3`,
      [codes],
    );
    const names = rows.map((r: any) => ({
      proxyId: Number(r.id),
      name: r.name as string,
      city: r.name_city as string,
      createdAt: r.name_created_at == null ? null : Number(r.name_created_at),
      upstream: { origin: r.origin as string, label: r.label as string, source: r.source_name as string | null, grade: r.grade ?? 'untested', city: r.city ?? null },
      holder: r.holder_user_id == null ? null : { user: { id: Number(r.holder_user_id), name: r.user_name as string }, profiles: Number(r.holder_count) },
      down: !!r.down,
      resting: r.holder_user_id == null && Number(r.lease_cooling_until) > now,
      lastTrafficAt: Number(r.traffic_at) || null,
      replaceRequestedAt: r.replace_requested_at == null ? null : Number(r.replace_requested_at),
    }));
    const cities = new Map<string, { city: string; names: number; free: number; held: number; down: number; spares: number }>();
    const of = (code: string) => {
      if (!cities.has(code)) cities.set(code, { city: code, names: 0, free: 0, held: 0, down: 0, spares: 0 });
      return cities.get(code)!;
    };
    for (const n of names) {
      const c = of(n.city);
      c.names++;
      if (n.down) c.down++;
      else if (n.holder) c.held++;
      else c.free++;
    }
    const unmapped = new Map<string, number>();
    for (const r of stock as any[]) {
      if (!r.healthy) continue;
      if (r.code && CITY_CODE.test(r.code)) of(r.code).spares += Number(r.n);
      else if (r.city) unmapped.set(r.city, (unmapped.get(r.city) ?? 0) + Number(r.n));
    }
    return {
      settings: await this.settings(),
      cities: [...cities.values()].sort((a, b) => a.city.localeCompare(b.city)),
      unmappedCities: [...unmapped].map(([cityName, count]) => ({ city: cityName, count })).sort((a, b) => b.count - a.count),
      names,
    };
  }

  /** Device: cities that have names, with how many this user could take now. */
  async cities(userId: number) {
    const rows = await this.db.query(
      `select p.name_city as city,
         count(*) filter (where not (${DOWN}) and p.holder_user_id is null and p.holder_count = 0
           and (p.lease_cooling_until <= $2 or p.last_user_id = $1)) as free
       from gkr_proxies p left join gkr_proxy_sources s on s.id = p.source_id
       where p.name is not null group by p.name_city order by p.name_city`,
      [userId, Date.now()],
    );
    return rows.map((r: any) => ({ city: r.city as string, free: Number(r.free) }));
  }

  /** Device: names this user could take now, and the ones they hold. Never the IP. */
  async namesFor(userId: number, cityCode: string | null) {
    const rows = await this.db.query(
      `select p.name, p.name_city, p.holder_user_id = $1 as yours, ${DOWN} as down
       from gkr_proxies p left join gkr_proxy_sources s on s.id = p.source_id
       where p.name is not null and ($3::text is null or p.name_city = $3)
         and (p.holder_user_id = $1 or (not (${DOWN}) and p.holder_user_id is null and p.holder_count = 0
           and (p.lease_cooling_until <= $2 or p.last_user_id = $1)))
       order by p.name_city, split_part(p.name, '-', 2)::int`,
      [userId, Date.now(), cityCode],
    );
    return rows.map((r: any) => ({ name: r.name as string, city: r.name_city as string, yours: !!r.yours, down: !!r.down }));
  }

  /** Why a user cannot take this name, or null when they may try. */
  async whyNot(userId: number, name: string): Promise<NameError | null> {
    const [p] = await this.db.query(
      `select p.holder_user_id, p.lease_cooling_until, p.last_user_id, ${DOWN} as down
       from gkr_proxies p left join gkr_proxy_sources s on s.id = p.source_id where p.name = $1`,
      [name],
    );
    if (!p) return new NameError(404, `No proxy is named ${name}`);
    if (p.holder_user_id != null && Number(p.holder_user_id) !== userId) return new NameError(409, `${name} is in use`);
    if (p.down) return new NameError(409, `${name} is down right now. Choose another name or use auto mode.`);
    if (p.holder_user_id == null && Number(p.lease_cooling_until) > Date.now() && Number(p.last_user_id) !== userId) {
      return new NameError(409, `${name} is resting after its last user. Choose another name or use auto mode.`);
    }
    return null;
  }
}
