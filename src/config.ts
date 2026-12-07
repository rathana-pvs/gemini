export interface Config {
  port: number;
  host: string;
  /** Secret used to encrypt Gemini keys at rest (AES-256-GCM). */
  masterKey: string;
  /** Bearer token for /admin endpoints. */
  adminToken: string;
  /** Supabase Postgres connection string. Required on Vercel; dev falls back to local PGlite. */
  databaseUrl: string | null;
  /** Local PGlite data directory used by `npm run dev` when DATABASE_URL is not set. */
  pgliteDir: string;
  upstreamBase: string;
  webshareApiKey?: string;
  /** How long a released proxy rests before another user can lease it. */
  leaseCoolingMs: number;
  /** Testing only, until the relay runs: include the upstream proxy URL in lease answers. */
  leaseUpstreamCredentials: boolean;
  /** Public address devices connect to for leased proxies (the SOCKS5 relay). */
  relayHost: string | null;
  relayPort: number;
  /** A name's upstream is only replaced after its holder carried no traffic for this long. */
  nameIdleMs: number;
  /** How often the relay process health-checks named and spare proxies (0: never; checks then run from the admin page only). */
  nameCheckMs: number;
  /** `npm run dev` also runs the relay when set ("host:port", e.g. 0.0.0.0:1080). */
  relayListen: { host: string; port: number } | null;
  /** Max upstream calls per client request (across keys). */
  maxAttempts: number;
  /** How long a request may wait in total for a cooling key to free up before we answer 429. */
  queueMaxWaitMs: number;
  /** Cooldown applied on 429 when Google does not send a retryDelay. */
  defaultCooldownMs: number;
  /** Base delay for exponential backoff after a transient (5xx / network) failure. */
  retryBackoffMs: number;
  /** Timeout until upstream response headers arrive. */
  requestTimeoutMs: number;
  /** model -> fallback model, used when the primary model is overloaded on every key. */
  fallbackModels: Record<string, string>;
  breakerThreshold: number;
  breakerBaseMs: number;
  breakerMaxMs: number;
  logRequests: boolean;
}

function int(v: string | undefined, d: number): number {
  if (v === undefined || v === '') return d;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Invalid number: ${v}`);
  return n;
}

/** Used when FALLBACK_MODELS is not set. Set FALLBACK_MODELS= (empty) to turn fallbacks off. */
export const DEFAULT_FALLBACKS = 'gemini-3.8-flash=gemini-3.5-flash-lite,gemini-3.5-flash=gemini-3.5-flash-lite';

export function parseFallbacks(v: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (v ?? '').split(',')) {
    const [from, to] = pair.split('=').map((s) => s?.trim().toLowerCase());
    if (from && to) out[from] = to;
  }
  return out;
}

/** "host:port" or just "port" (all interfaces). */
export function parseListen(v: string): { host: string; port: number } {
  const m = /^(?:\[?([^\]]*?)\]?:)?(\d{1,5})$/.exec(v.trim());
  const port = m ? Number(m[2]) : NaN;
  if (!m || port < 1 || port > 65535) throw new Error(`Invalid RELAY_LISTEN: ${v} (use host:port)`);
  return { host: m[1] || '0.0.0.0', port };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const masterKey = env.MASTER_KEY ?? '';
  const adminToken = env.ADMIN_TOKEN ?? '';
  if (masterKey.length < 16) throw new Error('MASTER_KEY must be set (16+ chars). Run `npm run setup` to generate a .env.');
  if (adminToken.length < 16) throw new Error('ADMIN_TOKEN must be set (16+ chars). Run `npm run setup` to generate a .env.');
  return {
    port: int(env.PORT, 8787),
    host: env.HOST || '127.0.0.1',
    masterKey,
    adminToken,
    databaseUrl: env.DATABASE_URL || null,
    pgliteDir: env.PGLITE_DIR || './data/pglite',
    upstreamBase: (env.UPSTREAM_BASE || 'https://generativelanguage.googleapis.com').replace(/\/+$/, ''),
    webshareApiKey: env.WEBSHARE_API_KEY?.trim() || undefined,
    leaseCoolingMs: int(env.LEASE_COOLING_HOURS, 24) * 3_600_000,
    leaseUpstreamCredentials: env.LEASE_UPSTREAM_CREDENTIALS === 'true',
    relayHost: env.RELAY_HOST?.trim() || null,
    relayPort: int(env.RELAY_PORT, 1080),
    nameIdleMs: int(env.NAME_IDLE_MINUTES, 10) * 60_000,
    nameCheckMs: int(env.NAME_CHECK_MINUTES, 30) * 60_000,
    relayListen: env.RELAY_LISTEN ? parseListen(env.RELAY_LISTEN) : null,
    maxAttempts: int(env.MAX_ATTEMPTS, 4),
    queueMaxWaitMs: int(env.QUEUE_MAX_WAIT_MS, 3_000),
    defaultCooldownMs: int(env.DEFAULT_COOLDOWN_MS, 60_000),
    retryBackoffMs: int(env.RETRY_BACKOFF_MS, 250),
    requestTimeoutMs: int(env.REQUEST_TIMEOUT_MS, 280_000),
    fallbackModels: parseFallbacks(env.FALLBACK_MODELS ?? DEFAULT_FALLBACKS),
    breakerThreshold: int(env.BREAKER_THRESHOLD, 3),
    breakerBaseMs: int(env.BREAKER_BASE_MS, 30_000),
    breakerMaxMs: int(env.BREAKER_MAX_MS, 600_000),
    logRequests: env.LOG_REQUESTS !== 'false',
  };
}
