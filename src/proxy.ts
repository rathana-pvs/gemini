import type { Config } from './config.js';
import type { Client } from './clients.js';
import { classify, type ErrorKind } from './errors.js';
import { type ApiKey, type KeyStore, type Reservation, normModel } from './store.js';
import type { ProxyEndpoint, ProxyPool } from './proxyPool.js';
import { sleep } from './time.js';

export interface ProxyRequest {
  method: string;
  /** Upstream path, e.g. /v1beta/models/gemini-3.8-flash:generateContent */
  path: string;
  /** Query string with the client's `key` already removed. */
  query: URLSearchParams;
  headers: Headers;
  body: Uint8Array | null;
  /** Normalized model id when the call consumes generation quota; null otherwise. */
  model: string | null;
  /** OpenAI-compatible endpoint: upstream auth is `Authorization: Bearer`. */
  openai: boolean;
  client: Client;
  signal?: AbortSignal;
}

interface Failure {
  status: number;
  body: string;
  headers: Headers;
  kind: ErrorKind | 'network';
}

const STRIP_RESPONSE = ['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive'];

export function gatewayError(status: number, code: string, message: string, retryAfterMs?: number | null): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (retryAfterMs != null) headers.set('retry-after', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  return new Response(JSON.stringify({ error: { code: status, status: code, message, source: 'gateway' } }), {
    status,
    headers,
  });
}

/** Pass bytes through untouched while picking out the last token count Gemini reports. */
export function tokenScanner(
  onDone: (tokens: number | null) => void | Promise<void>,
): TransformStream<Uint8Array, Uint8Array> {
  const dec = new TextDecoder();
  const re = /"(?:totalTokenCount|total_tokens)"\s*:\s*(\d+)/g;
  let tail = '';
  let last: number | null = null;
  return new TransformStream({
    transform(chunk, ctl) {
      ctl.enqueue(chunk);
      const text = tail + dec.decode(chunk, { stream: true });
      for (const m of text.matchAll(re)) last = Number(m[1]);
      tail = text.slice(-64);
    },
    async flush() {
      await onDone(last);
    },
  });
}

export function rewriteModel(req: ProxyRequest, model: string): ProxyRequest {
  if (req.openai) {
    if (!req.body) return req;
    try {
      const json = JSON.parse(new TextDecoder().decode(req.body));
      json.model = model;
      return { ...req, model, body: new TextEncoder().encode(JSON.stringify(json)) };
    } catch {
      return req;
    }
  }
  return { ...req, model, path: req.path.replace(/\/models\/[^/:]+:/, `/models/${model}:`) };
}

export class Proxy {
  constructor(
    private readonly cfg: Config,
    private readonly store: KeyStore,
    private readonly pool: ProxyPool,
  ) {}

  private log(msg: string): void {
    if (this.cfg.logRequests) console.log(`[${new Date().toISOString()}] ${msg}`);
  }

  async handle(req: ProxyRequest, allowFallback = true): Promise<Response> {
    const started = Date.now();
    const tried = new Set<number>();
    const est = req.model && req.body ? Math.ceil(req.body.byteLength / 4) : 0;
    let attempts = 0;
    let waited = 0;
    let last: Failure | null = null;
    let overloaded = 0;
    let proxyFailed = false;
    const what = req.model ?? req.path;
    const fallback = allowFallback && req.model ? this.cfg.fallbackModels[req.model] : undefined;

    while (attempts < this.cfg.maxAttempts) {
      if (req.signal?.aborted) return gatewayError(499, 'CANCELLED', 'Client closed request');
      const sel = await this.store.select(req.model, est, tried);
      if (!sel.ok) {
        if (sel.reason === 'no_keys') return gatewayError(503, 'UNAVAILABLE', 'No enabled API keys in the pool');
        // Every key was tried once: give transiently-failing keys another go after backoff.
        if (tried.size > 0) {
          tried.clear();
          continue;
        }
        const wait = sel.retryAfterMs;
        if (wait != null && waited + wait <= this.cfg.queueMaxWaitMs) {
          const ms = Math.max(wait, 50);
          await sleep(ms);
          waited += ms;
          continue;
        }
        break;
      }

      const endpoint = this.cfg.useProxyPool ? await this.pool.select() : null;
      if (this.cfg.useProxyPool && !endpoint) return gatewayError(503, 'UNAVAILABLE', 'No outbound proxy is available');
      const key = sel.key;
      tried.add(key.id);
      attempts++;
      const reservation = await this.store.reserve(key, req.model, est, req.client.id);

      let res: globalThis.Response;
      try {
        res = await this.fetchUpstream(req, key, endpoint);
        proxyFailed = false;
      } catch (err) {
        if (req.signal?.aborted) return gatewayError(499, 'CANCELLED', 'Client closed request');
        if (endpoint) {
          await this.pool.coolDown(endpoint.id);
          tried.delete(key.id);
          proxyFailed = true;
          this.log(`Outbound proxy #${endpoint.id} failed, attempt ${attempts}`);
          continue;
        }
        const msg = err instanceof Error ? err.message : String(err);
        await Promise.all([
          this.store.markFailure(key),
          this.store.recordError(key, req.model, req.client.id, `network: ${msg}`),
        ]);
        this.log(`${req.client.name} ${what} key#${key.id} network error (${msg}), attempt ${attempts}`);
        last = { status: 502, body: JSON.stringify({ error: { code: 502, message: msg } }), headers: new Headers(), kind: 'network' };
        await sleep(this.backoff(attempts));
        continue;
      }

      if (res.ok) {
        await this.store.markSuccess(key);
        this.log(`${req.client.name} ${what} -> key#${key.id}(…${key.last4}) ${res.status} attempt ${attempts} ${Date.now() - started}ms`);
        return this.passthrough(res, key, reservation);
      }

      const body = await res.text();
      const v = classify(res.status, body);
      await this.store.recordError(key, req.model, req.client.id, `${res.status} ${v.kind}`);
      this.log(`${req.client.name} ${what} key#${key.id}(…${key.last4}) ${res.status} ${v.kind}, attempt ${attempts}`);
      last = { status: res.status, body, headers: res.headers, kind: v.kind };

      switch (v.kind) {
        case 'client_error':
          // The request itself is wrong; another key won't help.
          return this.rebuild(last, key);
        case 'rate_limit':
          await this.store.markRateLimited(key, req.model, v.retryAfterMs ?? this.cfg.defaultCooldownMs);
          break;
        case 'daily_quota':
          await this.store.markDailyExhausted(key, req.model, v.retryAfterMs ?? this.cfg.defaultCooldownMs);
          break;
        case 'invalid_key':
          await this.store.markInvalid(key, `${res.status}: ${extractMessage(body)}`);
          break;
        case 'overloaded':
          // Model-wide overload, not the key's fault: don't trip the breaker.
          overloaded++;
          // Overload is model-wide, so more keys rarely help: with a fallback model, switch after 2 tries.
          if (fallback && overloaded >= 2) break;
          await sleep(this.backoff(attempts));
          break;
        case 'transient':
          await this.store.markFailure(key);
          await sleep(this.backoff(attempts));
          break;
      }
      if (fallback && overloaded >= 2) break;
    }

    if (proxyFailed) return gatewayError(503, 'UNAVAILABLE', 'Outbound proxy attempts failed');

    if (overloaded && fallback) {
      this.log(`${req.client.name} ${req.model} overloaded, falling back to ${fallback}`);
      const res = await this.handle(rewriteModel(req, normModel(fallback)), false);
      const headers = new Headers(res.headers);
      headers.set('x-gateway-fallback-model', fallback);
      return new Response(res.body, { status: res.status, headers });
    }

    if (last && (last.kind === 'transient' || last.kind === 'overloaded' || last.kind === 'network')) {
      return this.rebuild(last, null);
    }
    const sel = await this.store.select(req.model, est, new Set());
    const retryAfter = sel.ok ? 1000 : sel.retryAfterMs;
    return gatewayError(
      429,
      'RESOURCE_EXHAUSTED',
      `All API keys are rate-limited or out of quota${req.model ? ` for ${req.model}` : ''}. ` +
        (retryAfter != null ? `Retry in ~${Math.ceil(retryAfter / 1000)}s.` : 'Daily quotas reset at midnight Pacific time.'),
      retryAfter ?? undefined,
    );
  }

  private backoff(attempt: number): number {
    return Math.min(this.cfg.retryBackoffMs * 2 ** (attempt - 1), 4_000);
  }

  private async fetchUpstream(req: ProxyRequest, key: ApiKey, endpoint: ProxyEndpoint | null): Promise<globalThis.Response> {
    const qs = req.query.toString();
    const url = `${this.cfg.upstreamBase}${req.path}${qs ? `?${qs}` : ''}`;
    const headers = new Headers(req.headers);
    if (req.openai) headers.set('authorization', `Bearer ${key.apiKey}`);
    else headers.set('x-goog-api-key', key.apiKey);

    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error('upstream timeout')), this.cfg.requestTimeoutMs);
    const signal = req.signal ? AbortSignal.any([timeout.signal, req.signal]) : timeout.signal;
    try {
      const init: RequestInit = {
        method: req.method,
        headers,
        body: (req.body as BodyInit | null) ?? undefined,
        signal,
      };
      return await (endpoint ? this.pool.fetch(endpoint, url, init) : fetch(url, init));
    } finally {
      clearTimeout(timer); // only guards time-to-headers; streaming bodies may run long
    }
  }

  private passthrough(res: globalThis.Response, key: ApiKey, reservation: Reservation): Response {
    const headers = new Headers(res.headers);
    for (const h of STRIP_RESPONSE) headers.delete(h);
    headers.set('x-gateway-key-id', String(key.id));
    if (!res.body) return new Response(null, { status: res.status, headers });
    const body = res.body.pipeThrough(
      tokenScanner(async (tokens) => {
        if (tokens == null) return;
        try {
          await this.store.finish(reservation, tokens);
        } catch (e) {
          console.error('[proxy] failed to record token usage', e);
        }
      }),
    );
    return new Response(body, { status: res.status, headers });
  }

  private rebuild(f: Failure, key: ApiKey | null): Response {
    const headers = new Headers(f.headers);
    for (const h of STRIP_RESPONSE) headers.delete(h);
    if (key) headers.set('x-gateway-key-id', String(key.id));
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    return new Response(f.body, { status: f.status, headers });
  }
}

function extractMessage(body: string): string {
  try {
    const j = JSON.parse(body);
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    return String(e?.message ?? body).slice(0, 300);
  } catch {
    return body.slice(0, 300);
  }
}
