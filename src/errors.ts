export type ErrorKind = 'rate_limit' | 'daily_quota' | 'invalid_key' | 'overloaded' | 'transient' | 'client_error';

export interface Verdict {
  kind: ErrorKind;
  retryAfterMs: number | null;
}

const DAILY = /PerDay|per[ _-]day|RequestsPerDay|daily/i;
const ZERO_LIMIT = /limit:\s*0\b/; // model not available on this tier at all
const INVALID_KEY =
  /API_KEY_INVALID|API key not valid|API key expired|API_KEY_SERVICE_BLOCKED|SERVICE_DISABLED|CONSUMER_SUSPENDED|has not been used in project|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED/i;

/** Parse "37s" / "1.5s" retryDelay out of a google.rpc.RetryInfo detail. */
export function parseRetryDelay(body: string): number | null {
  const m = body.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  return m ? Math.ceil(Number(m[1]) * 1000) : null;
}

/** Decide what an upstream error means for the key that produced it. */
export function classify(status: number, body: string): Verdict {
  const retryAfterMs = parseRetryDelay(body);
  if (status === 429) {
    if (DAILY.test(body) || ZERO_LIMIT.test(body)) return { kind: 'daily_quota', retryAfterMs };
    return { kind: 'rate_limit', retryAfterMs };
  }
  if (status === 401) return { kind: 'invalid_key', retryAfterMs: null };
  if ((status === 400 || status === 403) && INVALID_KEY.test(body)) return { kind: 'invalid_key', retryAfterMs: null };
  if (status === 503) return { kind: 'overloaded', retryAfterMs };
  if (status === 408 || status >= 500) return { kind: 'transient', retryAfterMs };
  return { kind: 'client_error', retryAfterMs: null };
}
