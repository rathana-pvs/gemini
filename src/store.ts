import type { Db } from './db.js';
import { type Vault, sha256 } from './crypto.js';
import { pacificDay } from './time.js';

export interface ModelLimits {
  rpm?: number;
  tpm?: number;
  rpd?: number;
}
/** Keyed by model id, plus an optional "default" entry applied to every model. */
export type Limits = Record<string, ModelLimits>;

export interface ApiKey {
  id: number;
  label: string;
  apiKey: string;
  last4: string;
  /** Google Cloud project. Keys in the same project share quota, cooldowns and counters. */
  project: string | null;
  scope: string;
  tier: string;
  priority: number;
  limits: Limits;
  failures: number;
}

export interface BreakerOptions {
  breakerThreshold: number;
  breakerBaseMs: number;
  breakerMaxMs: number;
}

export type Selection =
  | { ok: true; key: ApiKey }
  | { ok: false; reason: 'no_keys' | 'unavailable'; retryAfterMs: number | null };

/** A reserved upstream call, so the real token count can replace the estimate later. */
export interface Reservation {
  eventId: number;
  key: ApiKey;
  model: string;
  clientId: number;
}

export interface KeyInput {
  key?: string;
  label?: string;
  project?: string | null;
  tier?: string;
  priority?: number;
  limits?: Limits;
  enabled?: boolean;
}

const WINDOW = 60_000;
const EVENT_RETENTION = 5 * 60_000;
/** Model name used for calls that do not consume per-model quota (e.g. models.list). */
export const NO_MODEL = '-';
const SCOPE = `coalesce('p:' || k.project, 'k:' || k.id::text)`;

export const normModel = (m: string): string => m.replace(/^models\//, '').trim().toLowerCase();
const n = (v: unknown): number => (v == null ? 0 : Number(v));

export function validLimits(l: unknown): l is Limits {
  if (!l || typeof l !== 'object' || Array.isArray(l)) return false;
  return Object.values(l).every(
    (m) =>
      m &&
      typeof m === 'object' &&
      Object.entries(m).every(([k, v]) => ['rpm', 'tpm', 'rpd'].includes(k) && typeof v === 'number' && v >= 0),
  );
}

/**
 * Key pool backed by Postgres, so every serverless instance sees the same cooldowns,
 * counters and breaker state.
 */
export class KeyStore {
  /** key_enc -> plaintext, so we don't decrypt on every request. */
  private readonly plain = new Map<string, string>();

  constructor(
    private readonly db: Db,
    private readonly vault: Vault,
    private readonly opts: BreakerOptions,
  ) {}

  private toKey(r: any): ApiKey | null {
    let apiKey = this.plain.get(r.key_enc);
    if (!apiKey) {
      try {
        apiKey = this.vault.decrypt(r.key_enc);
      } catch {
        console.error(`[store] key #${r.id} cannot be decrypted (wrong MASTER_KEY?) — skipped`);
        return null;
      }
      this.plain.set(r.key_enc, apiKey);
    }
    return {
      id: n(r.id),
      label: r.label,
      apiKey,
      last4: r.key_last4,
      project: r.project || null,
      scope: r.scope,
      tier: r.tier,
      priority: n(r.priority),
      limits: (typeof r.limits === 'string' ? JSON.parse(r.limits) : r.limits) ?? {},
      failures: n(r.failures),
    };
  }

  static limitsFor(limits: Limits, model: string): ModelLimits {
    return { ...limits.default, ...limits[model] };
  }

  /**
   * Pick the best key for `model`:
   *  1. skip disabled / invalid / breaker-open / excluded keys
   *  2. skip keys whose project is cooling down or out of daily quota for this model
   *  3. skip keys that would exceed known RPM / TPM / RPD limits
   *  4. rank by priority, then remaining headroom, then least recently used
   */
  async select(model: string | null, estTokens: number, exclude: Set<number>): Promise<Selection> {
    const now = Date.now();
    const today = pacificDay(now);
    const m = model ?? NO_MODEL;
    const rows = await this.db.query(
      `select k.*, ${SCOPE} as scope,
              ms.cooldown_until, ms.exhausted_day, ms.rpd_day, ms.rpd,
              w.n as win_n, w.toks as win_toks, w.oldest as win_oldest
       from gkr_keys k
       left join gkr_model_state ms on ms.scope = ${SCOPE} and ms.model = $1
       left join lateral (
         select count(*) as n, coalesce(sum(e.tokens), 0) as toks, min(e.at) as oldest
         from gkr_events e where e.scope = ${SCOPE} and e.model = $1 and e.at > $2
       ) w on true
       where k.enabled and k.invalid_reason is null
       order by k.id`,
      [m, now - WINDOW],
    );

    let soonest: number | null = null;
    const wait = (ms: number) => {
      soonest = soonest === null ? ms : Math.min(soonest, ms);
    };
    const cands: Array<{ k: ApiKey; headroom: number; lastUsed: number }> = [];

    for (const r of rows) {
      const id = n(r.id);
      if (exclude.has(id)) continue;
      const breaker = n(r.breaker_until);
      if (breaker > now) {
        wait(breaker - now);
        continue;
      }
      let headroom = 1;
      if (model) {
        if (r.exhausted_day === today) continue;
        const cool = n(r.cooldown_until);
        if (cool > now) {
          wait(cool - now);
          continue;
        }
        const limits = (typeof r.limits === 'string' ? JSON.parse(r.limits) : r.limits) ?? {};
        const lim = KeyStore.limitsFor(limits, model);
        const reqs = n(r.win_n);
        const toks = n(r.win_toks);
        const oldest = n(r.win_oldest);
        const rpd = r.rpd_day === today ? n(r.rpd) : 0;
        if (lim.rpm) {
          if (reqs >= lim.rpm) {
            wait(oldest + WINDOW - now);
            continue;
          }
          headroom = Math.min(headroom, (lim.rpm - reqs) / lim.rpm);
        }
        if (lim.tpm) {
          if (toks > 0 && toks + estTokens > lim.tpm) {
            wait(oldest + WINDOW - now);
            continue;
          }
          headroom = Math.min(headroom, Math.max(0, lim.tpm - toks) / lim.tpm);
        }
        if (lim.rpd) {
          if (rpd >= lim.rpd) continue;
          headroom = Math.min(headroom, (lim.rpd - rpd) / lim.rpd);
        }
      }
      const k = this.toKey(r);
      if (k) cands.push({ k, headroom, lastUsed: n(r.last_used_at) });
    }

    if (!cands.length) return { ok: false, reason: rows.length ? 'unavailable' : 'no_keys', retryAfterMs: soonest };
    cands.sort((a, b) => b.k.priority - a.k.priority || b.headroom - a.headroom || a.lastUsed - b.lastUsed);
    return { ok: true, key: cands[0].k };
  }

  /** Record that we are about to call upstream with this key (one round trip). */
  async reserve(key: ApiKey, model: string | null, estTokens: number, clientId: number): Promise<Reservation> {
    const now = Date.now();
    const m = model ?? NO_MODEL;
    const rows = await this.db.query<{ id: unknown }>(
      `with ev as (
         insert into gkr_events (scope, model, client_id, at, tokens) values ($1, $2, $3, $4, $5) returning id
       ), ms as (
         insert into gkr_model_state (scope, model, rpd_day, rpd) values ($1, $2, $6, 1)
         on conflict (scope, model) do update set
           rpd = case when gkr_model_state.rpd_day = excluded.rpd_day then gkr_model_state.rpd + 1 else 1 end,
           rpd_day = excluded.rpd_day
       ), k as (
         update gkr_keys set last_used_at = $4 where id = $7
       ), u as (
         insert into gkr_usage (day, key_id, client_id, model, requests) values ($6, $7, $3, $2, 1)
         on conflict (day, key_id, client_id, model) do update set requests = gkr_usage.requests + 1
       )
       select id from ev`,
      [key.scope, m, clientId, now, estTokens, pacificDay(now), key.id],
    );
    if (Math.random() < 0.02) await this.db.query('delete from gkr_events where at < $1', [now - EVENT_RETENTION]);
    return { eventId: n(rows[0]?.id), key, model: m, clientId };
  }

  /** Store the real token count once the response finished. */
  async finish(r: Reservation, tokens: number): Promise<void> {
    await this.db.query(
      `with e as (update gkr_events set tokens = $2 where id = $1)
       insert into gkr_usage (day, key_id, client_id, model, tokens) values ($3, $4, $5, $6, $2)
       on conflict (day, key_id, client_id, model) do update set tokens = gkr_usage.tokens + excluded.tokens`,
      [r.eventId, tokens, pacificDay(), r.key.id, r.clientId, r.model],
    );
  }

  async markSuccess(k: ApiKey): Promise<void> {
    if (k.failures > 0) await this.db.query('update gkr_keys set failures = 0, breaker_until = 0 where id = $1', [k.id]);
  }

  /** Remember the last error on the key and count it in usage. */
  async recordError(k: ApiKey, model: string | null, clientId: number, msg: string): Promise<void> {
    const now = Date.now();
    await this.db.query(
      `with k as (update gkr_keys set last_error = $1, last_error_at = $2 where id = $3)
       insert into gkr_usage (day, key_id, client_id, model, errors) values ($4, $3, $5, $6, 1)
       on conflict (day, key_id, client_id, model) do update set errors = gkr_usage.errors + 1`,
      [msg.slice(0, 500), now, k.id, pacificDay(now), clientId, model ?? NO_MODEL],
    );
  }

  /** 429 per-minute limit: the whole project cools down for this model. */
  async markRateLimited(k: ApiKey, model: string | null, ms: number): Promise<void> {
    const until = Date.now() + ms;
    if (!model) {
      await this.db.query('update gkr_keys set breaker_until = greatest(breaker_until, $2) where id = $1', [k.id, until]);
      return;
    }
    await this.db.query(
      `insert into gkr_model_state (scope, model, cooldown_until) values ($1, $2, $3)
       on conflict (scope, model) do update set cooldown_until = greatest(gkr_model_state.cooldown_until, excluded.cooldown_until)`,
      [k.scope, model, until],
    );
  }

  /** 429 daily limit: project is out for this model until midnight Pacific. */
  async markDailyExhausted(k: ApiKey, model: string | null, fallbackMs: number): Promise<void> {
    if (!model) return this.markRateLimited(k, null, fallbackMs);
    await this.db.query(
      `insert into gkr_model_state (scope, model, exhausted_day) values ($1, $2, $3)
       on conflict (scope, model) do update set exhausted_day = excluded.exhausted_day`,
      [k.scope, model, pacificDay()],
    );
  }

  /** Bad / revoked / blocked key: take it out until an admin re-enables it. */
  async markInvalid(k: ApiKey, reason: string): Promise<void> {
    await this.db.query('update gkr_keys set invalid_reason = $2 where id = $1', [k.id, reason.slice(0, 500)]);
  }

  /** Transient failure (5xx / network). Opens the circuit breaker after N in a row. */
  async markFailure(k: ApiKey): Promise<void> {
    await this.db.query(
      `update gkr_keys set
         failures = failures + 1,
         breaker_until = case when failures + 1 >= $2::int
           then $3::bigint + least($4::float8 * power(2, failures + 1 - $2::int), $5::float8)::bigint
           else breaker_until end
       where id = $1`,
      [k.id, this.opts.breakerThreshold, Date.now(), this.opts.breakerBaseMs, this.opts.breakerMaxMs],
    );
  }

  // ---- admin ----------------------------------------------------------------

  async getKey(id: number): Promise<ApiKey | null> {
    const rows = await this.db.query(`select k.*, ${SCOPE} as scope from gkr_keys k where k.id = $1`, [id]);
    return rows[0] ? this.toKey(rows[0]) : null;
  }

  /** Clear cooldowns, exhausted flags and breaker for a key and its project. */
  async reset(id: number): Promise<boolean> {
    const k = await this.getKey(id);
    if (!k) return false;
    await Promise.all([
      this.db.query('delete from gkr_model_state where scope = $1', [k.scope]),
      this.db.query('delete from gkr_events where scope = $1', [k.scope]),
      this.db.query('update gkr_keys set failures = 0, breaker_until = 0 where id = $1', [k.id]),
    ]);
    return true;
  }

  async addKeys(items: KeyInput[]): Promise<{ added: number[]; duplicates: number; errors: string[] }> {
    const added: number[] = [];
    let duplicates = 0;
    const errors: string[] = [];
    for (const [i, it] of items.entries()) {
      const key = typeof it.key === 'string' ? it.key.trim() : '';
      if (!key) {
        errors.push(`#${i}: missing key`);
        continue;
      }
      if (it.limits !== undefined && !validLimits(it.limits)) {
        errors.push(`#${i}: limits must look like {"default":{"rpm":10,"tpm":250000,"rpd":250}}`);
        continue;
      }
      const rows = await this.db.query<{ id: unknown }>(
        `insert into gkr_keys (label, key_enc, key_hash, key_last4, project, tier, priority, limits, enabled, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8::text::jsonb, $9, $10)
         on conflict (key_hash) do nothing returning id`,
        [
          it.label ?? '',
          this.vault.encrypt(key),
          sha256(key),
          key.slice(-4),
          it.project?.trim() || null,
          it.tier ?? 'free',
          Number(it.priority ?? 0),
          JSON.stringify(it.limits ?? {}),
          it.enabled !== false,
          Date.now(),
        ],
      );
      if (rows.length) added.push(n(rows[0].id));
      else duplicates++;
    }
    return { added, duplicates, errors };
  }

  async updateKey(id: number, p: KeyInput): Promise<boolean> {
    const rows = await this.db.query(
      `update gkr_keys set
         label    = coalesce($2, label),
         project  = case when $3::boolean then $4 else project end,
         tier     = coalesce($5, tier),
         priority = coalesce($6::int, priority),
         limits   = coalesce($7::text::jsonb, limits),
         enabled  = coalesce($8::boolean, enabled),
         -- re-enabling clears an "invalid" mark and the breaker
         invalid_reason = case when $8::boolean is true then null else invalid_reason end,
         failures       = case when $8::boolean is true then 0 else failures end,
         breaker_until  = case when $8::boolean is true then 0 else breaker_until end
       where id = $1 returning id`,
      [
        id,
        p.label ?? null,
        p.project !== undefined,
        p.project?.trim() || null,
        p.tier ?? null,
        p.priority === undefined ? null : Number(p.priority),
        p.limits === undefined ? null : JSON.stringify(p.limits),
        p.enabled === undefined ? null : p.enabled,
      ],
    );
    return rows.length > 0;
  }

  async deleteKey(id: number): Promise<boolean> {
    const rows = await this.db.query('delete from gkr_keys where id = $1 returning id', [id]);
    return rows.length > 0;
  }

  async clearInvalid(id: number): Promise<void> {
    await this.db.query('update gkr_keys set invalid_reason = null, failures = 0, breaker_until = 0 where id = $1', [id]);
  }

  async counts(): Promise<{ keys: number; usable: number }> {
    const [r] = await this.db.query(
      'select count(*) as keys, count(*) filter (where enabled and invalid_reason is null) as usable from gkr_keys',
    );
    return { keys: n(r?.keys), usable: n(r?.usable) };
  }

  async snapshot() {
    const now = Date.now();
    const today = pacificDay(now);
    const [keys, states, wins, usage] = await Promise.all([
      this.db.query(`select k.*, ${SCOPE} as scope from gkr_keys k order by k.id`),
      this.db.query('select * from gkr_model_state'),
      this.db.query(
        'select scope, model, count(*) as n, coalesce(sum(tokens), 0) as toks from gkr_events where at > $1 group by scope, model',
        [now - WINDOW],
      ),
      this.db.query(
        'select key_id, sum(requests) as r, sum(tokens) as t, sum(errors) as e from gkr_usage where day = $1 group by key_id',
        [today],
      ),
    ]);
    const winBy = new Map(wins.map((w: any) => [`${w.scope}|${w.model}`, { n: n(w.n), toks: n(w.toks) }]));
    const useBy = new Map(usage.map((u: any) => [n(u.key_id), { requests: n(u.r), tokens: n(u.t), errors: n(u.e) }]));

    return keys.map((r: any) => {
      const limits: Limits = (typeof r.limits === 'string' ? JSON.parse(r.limits) : r.limits) ?? {};
      const cooling: Array<{ model: string; secondsLeft: number }> = [];
      const exhausted: string[] = [];
      const models: Array<{ model: string; rpm: number; tpm: number; rpd: number; limits: ModelLimits }> = [];
      for (const s of states as any[]) {
        if (s.scope !== r.scope || s.model === NO_MODEL) continue;
        const cool = n(s.cooldown_until);
        if (cool > now) cooling.push({ model: s.model, secondsLeft: Math.ceil((cool - now) / 1000) });
        if (s.exhausted_day === today) exhausted.push(s.model);
        const w = winBy.get(`${s.scope}|${s.model}`);
        models.push({
          model: s.model,
          rpm: w?.n ?? 0,
          tpm: w?.toks ?? 0,
          rpd: s.rpd_day === today ? n(s.rpd) : 0,
          limits: KeyStore.limitsFor(limits, s.model),
        });
      }
      const breaker = n(r.breaker_until);
      const status = !r.enabled
        ? 'disabled'
        : r.invalid_reason
          ? 'invalid'
          : breaker > now
            ? 'breaker_open'
            : cooling.length
              ? 'cooling'
              : exhausted.length
                ? 'exhausted'
                : 'active';
      return {
        id: n(r.id),
        label: r.label,
        last4: r.key_last4,
        project: r.project,
        tier: r.tier,
        priority: n(r.priority),
        limits,
        enabled: !!r.enabled,
        invalidReason: r.invalid_reason,
        status,
        cooling,
        exhausted,
        models,
        breakerSecondsLeft: breaker > now ? Math.ceil((breaker - now) / 1000) : 0,
        consecutiveFailures: n(r.failures),
        lastError: r.last_error,
        lastErrorAt: n(r.last_error_at) || null,
        lastUsedAt: n(r.last_used_at) || null,
        today: useBy.get(n(r.id)) ?? { requests: 0, tokens: 0, errors: 0 },
      };
    });
  }

  async usageReport(day: string) {
    const q = (group: string) =>
      this.db.query(
        `select ${group} as name, sum(u.requests) as requests, sum(u.tokens) as tokens, sum(u.errors) as errors
         from gkr_usage u left join gkr_clients c on c.id = u.client_id
           left join gkr_devices d on d.client_id = u.client_id
           left join gkr_users us on us.id = d.user_id
         where u.day = $1 group by ${group} order by sum(u.requests) desc`,
        [day],
      );
    const fix = (rows: any[]) =>
      rows.map((r) => ({ name: r.name, requests: n(r.requests), tokens: n(r.tokens), errors: n(r.errors) }));
    // Legacy tokens (no user) are grouped under "(legacy tokens)"; deleted clients under "(deleted)".
    const userName = `case when c.id is null then '(deleted)' else coalesce(us.name, '(legacy tokens)') end`;
    const [byClient, byModel, byUser] = await Promise.all([q('c.name'), q('u.model'), q(userName)]);
    return { day, byClient: fix(byClient), byModel: fix(byModel), byUser: fix(byUser) };
  }
}
