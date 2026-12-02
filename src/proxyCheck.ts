import { connect as netConnect, isIP, type Socket } from 'node:net';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { randomBytes } from 'node:crypto';
import type { Health } from './proxyPool.js';

/**
 * Proxy checks, run from this server (the relay sends customer traffic from here, so this is where speed matters):
 * 1. Quick check: open a tunnel through the proxy and look up the exit IP and its location.
 * 2. Speed: one timed download and one timed upload through the proxy (Cloudflare's speed endpoints).
 * Grades match anti_bot_browser: good, slow (under 1 Mbps either way, still usable), timeout (one direction
 * got nothing through), dead (no traffic at all).
 */
export const MIN_SPEED_MBPS = 1;
const TUNNEL_TIMEOUT_MS = 8_000;
const DOWNLOAD = { seconds: 5, cap: 2_000_000 };
const UPLOAD = { seconds: 8, cap: 500_000 };
const MIN_SAMPLE_BYTES = 32_000;
const SPEED_HOST = 'speed.cloudflare.com';
const GEO_HOST = 'ipwho.is';

export interface CheckTargets { speedHost: string; geoHost: string; port: number; tls: boolean }
const DEFAULT_TARGETS: CheckTargets = { speedHost: SPEED_HOST, geoHost: GEO_HOST, port: 443, tls: true };

const once = <T>(socket: Socket, timeoutMs: number, read: (chunk: Buffer, done: (v: T) => void, fail: (e: Error) => void) => void) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Timed out')), timeoutMs);
    const finish = (error: Error | null, value?: T) => {
      clearTimeout(timer);
      socket.off('data', onData).off('error', onError).off('close', onClose);
      if (error) reject(error); else resolve(value as T);
    };
    const onData = (chunk: Buffer) => read(chunk, (v) => finish(null, v), (e) => finish(e));
    const onError = (e: Error) => finish(e);
    const onClose = () => finish(new Error('The proxy closed the connection'));
    socket.on('data', onData).on('error', onError).on('close', onClose);
  });

function dial(host: string, port: number, tls: boolean, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket: Socket = tls ? tlsConnect({ host, port, servername: isIP(host) ? undefined : host }) : netConnect({ host, port });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('Could not connect to the proxy')); }, timeoutMs);
    socket.once(tls ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve(socket); });
    socket.once('error', () => { clearTimeout(timer); reject(new Error('Could not connect to the proxy')); });
  });
}

/** A TCP stream to host:port through the proxy: HTTP CONNECT for http(s) proxies, RFC 1928/1929 for SOCKS5. */
export async function openTunnel(proxy: URL, host: string, port: number, timeoutMs = TUNNEL_TIMEOUT_MS): Promise<Socket> {
  const user = decodeURIComponent(proxy.username);
  const pass = decodeURIComponent(proxy.password);
  const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
  const proxyHost = proxy.hostname.replace(/^\[|\]$/g, '');
  const socket = await dial(proxyHost, proxyPort, proxy.protocol === 'https:', timeoutMs);
  try {
    if (proxy.protocol === 'socks5:') {
      socket.write(Buffer.from(user || pass ? [5, 2, 0, 2] : [5, 1, 0]));
      const method = await once<number>(socket, timeoutMs, (c, done, fail) => (c[0] === 5 ? done(c[1]) : fail(new Error('Not a SOCKS5 proxy'))));
      if (method === 2) {
        const u = Buffer.from(user), p = Buffer.from(pass);
        socket.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([p.length]), p]));
        const ok = await once<boolean>(socket, timeoutMs, (c, done) => done(c[1] === 0));
        if (!ok) throw new Error('The proxy rejected its username or password');
      } else if (method !== 0) {
        throw new Error('The proxy wants a login method this check does not support');
      }
      const name = Buffer.from(host);
      socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]));
      let reply = Buffer.alloc(0);
      await once<void>(socket, timeoutMs, (c, done, fail) => {
        reply = Buffer.concat([reply, c]);
        if (reply.length < 2) return;
        if (reply[1] !== 0) return fail(new Error(reply[1] === 2 ? 'The proxy refused the connection' : `The proxy could not connect (SOCKS code ${reply[1]})`));
        const need = reply[3] === 1 ? 10 : reply[3] === 4 ? 22 : reply[3] === 3 ? 7 + reply[4] : 10;
        if (reply.length >= need) done();
      });
    } else {
      const auth = user || pass ? `Proxy-Authorization: Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}\r\n` : '';
      socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`);
      let head = '';
      const status = await once<number>(socket, timeoutMs, (c, done) => {
        head += c.toString('latin1');
        if (head.includes('\r\n\r\n')) done(Number(head.split(' ')[1]));
      });
      if (status === 407) throw new Error('The proxy rejected its username or password');
      if (status !== 200) throw new Error(`The proxy answered HTTP ${status}`);
    }
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

interface HttpResult { status: number; body: Buffer; bytes: number; firstByteAt: number; endAt: number; timedOut: boolean }

/** One HTTP/1.1 request over a tunnel. Stops at maxMs; what arrived by then still counts (for downloads). */
async function request(proxy: URL, target: { host: string; port: number; tls: boolean }, method: string, path: string,
  body: Buffer | null, maxMs: number, keepBody: boolean): Promise<HttpResult & { sentAt: number }> {
  const raw = await openTunnel(proxy, target.host, target.port);
  const socket: Socket | TLSSocket = target.tls ? await new Promise<TLSSocket>((resolve, reject) => {
    const s = tlsConnect({ socket: raw, servername: target.host });
    const timer = setTimeout(() => { s.destroy(); reject(new Error('TLS through the proxy timed out')); }, TUNNEL_TIMEOUT_MS);
    s.once('secureConnect', () => { clearTimeout(timer); resolve(s); });
    s.once('error', (e) => { clearTimeout(timer); reject(e); });
  }) : raw;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let head: Buffer | null = null, pending = Buffer.alloc(0), status = 0, length = Infinity, bytes = 0, chunked = false;
    let firstByteAt = 0;
    const sentAt = Date.now();
    const finish = (timedOut: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      if (!head && !timedOut) return reject(new Error('No answer came through the proxy'));
      const all = Buffer.concat(chunks);
      resolve({ status, body: chunked && keepBody ? dechunk(all) : all, bytes, firstByteAt, endAt: Date.now(), timedOut, sentAt });
    };
    const timer = setTimeout(() => finish(true), maxMs);
    socket.on('data', (c: Buffer) => {
      if (!head) {
        pending = Buffer.concat([pending, c]);
        const at = pending.indexOf('\r\n\r\n');
        if (at < 0) return;
        head = pending.subarray(0, at);
        const text = head.toString('latin1');
        status = Number(text.split(' ')[1]);
        const m = /\r\ncontent-length:\s*(\d+)/i.exec(text);
        if (m) length = Number(m[1]);
        chunked = /\r\ntransfer-encoding:\s*chunked/i.test(text);
        c = pending.subarray(at + 4);
        firstByteAt = Date.now();
      }
      bytes += c.length;
      if (keepBody) chunks.push(c);
      if (bytes >= length) finish(false);
    });
    socket.on('end', () => finish(false));
    socket.on('error', () => finish(!!head));
    const headers = [`${method} ${path} HTTP/1.1`, `Host: ${target.host}`, 'Connection: close', 'Cache-Control: no-cache',
      'User-Agent: central-server-proxy-check', 'Accept-Encoding: identity'];
    if (body) headers.push('Content-Type: application/octet-stream', `Content-Length: ${body.length}`);
    socket.write(headers.join('\r\n') + '\r\n\r\n');
    if (body) socket.write(body);
  });
}

/** Decodes a chunked body that arrived in full (used only for the small location answer). */
function dechunk(body: Buffer): Buffer {
  const out: Buffer[] = [];
  let at = 0;
  while (at < body.length) {
    const eol = body.indexOf('\r\n', at);
    if (eol < 0) break;
    const size = parseInt(body.subarray(at, eol).toString('latin1'), 16);
    if (!size) break;
    out.push(body.subarray(eol + 2, eol + 2 + size));
    at = eol + 2 + size + 2;
  }
  return Buffer.concat(out);
}

const mbps = (bytes: number, ms: number) => Math.round((bytes * 8 / (ms / 1000) / 1_000_000) * 100) / 100;

export async function checkProxy(proxy: URL, targets: CheckTargets = DEFAULT_TARGETS): Promise<Health> {
  const health: Health = {
    checked_at: Date.now(), reachable: false, connect_ms: null, download_mbps: null, upload_mbps: null,
    exit_ip: null, country_code: null, city: null, timezone: null, grade: 'dead', error: null,
  };
  // 1. Tunnel and exit location.
  try {
    const started = Date.now();
    const tunnel = await openTunnel(proxy, targets.geoHost, targets.port);
    health.connect_ms = Date.now() - started;
    tunnel.destroy();
    health.reachable = true;
    const geo = await request(proxy, { host: targets.geoHost, port: targets.port, tls: targets.tls }, 'GET', '/', null, 10_000, true);
    if (geo.status === 200) {
      const data = JSON.parse(geo.body.toString('utf8'));
      if (typeof data?.ip === 'string') health.exit_ip = data.ip;
      if (typeof data?.country_code === 'string' && /^[A-Z]{2}$/i.test(data.country_code)) health.country_code = data.country_code.toUpperCase();
      if (typeof data?.city === 'string') health.city = data.city.slice(0, 80);
      const tz = data?.timezone?.id ?? data?.timezone;
      if (typeof tz === 'string') health.timezone = tz.slice(0, 64);
    }
  } catch (error) {
    if (!health.reachable) {
      health.error = error instanceof Error ? error.message : 'Could not connect to the proxy';
      return health;
    }
    // The tunnel works but the location lookup failed; speed still decides the grade.
  }
  // 2. Speed, one sample each way.
  const speed = { host: targets.speedHost, port: targets.port, tls: targets.tls };
  try {
    const d = await request(proxy, speed, 'GET', `/__down?bytes=${DOWNLOAD.cap}`, null, DOWNLOAD.seconds * 1000, false);
    // Very fast transfers are timed as at least 50 ms rather than dropped.
    const ms = Math.max(50, d.endAt - (d.firstByteAt || d.endAt));
    if (d.status === 200 && d.bytes >= MIN_SAMPLE_BYTES) health.download_mbps = mbps(d.bytes, ms);
  } catch { /* no download got through */ }
  try {
    const payload = randomBytes(UPLOAD.cap);
    const u = await request(proxy, speed, 'POST', '/__up', payload, UPLOAD.seconds * 1000, false);
    // Only a finished upload counts: the answer arrives after the server received the whole payload.
    if (!u.timedOut && u.status === 200 && u.firstByteAt) health.upload_mbps = mbps(payload.length, Math.max(50, u.firstByteAt - u.sentAt));
  } catch { /* no upload got through */ }

  const down = health.download_mbps, up = health.upload_mbps;
  if (down == null && up == null) {
    health.grade = health.exit_ip ? 'timeout' : 'dead';
    health.error = health.exit_ip ? 'Speed tests got nothing through' : 'No traffic got through. Check the login or whether the proxy expired.';
  } else if (down == null || up == null) {
    health.grade = 'timeout';
    health.error = down == null ? 'Download timed out' : 'Upload timed out';
  } else {
    health.grade = Math.min(down, up) < MIN_SPEED_MBPS ? 'slow' : 'good';
  }
  return health;
}

/** Runs checks a few at a time and saves each result. One run at a time per server process. */
export class ProxyChecker {
  private job: { id: string; total: number; done: number; startedAt: number; finishedAt: number | null } | null = null;

  constructor(
    private readonly load: (ids: number[]) => Promise<Array<{ id: number; url: URL }>>,
    private readonly save: (id: number, health: Health) => Promise<void>,
    private readonly check: (url: URL) => Promise<Health> = (url) => checkProxy(url),
    private readonly atOnce = 8,
  ) {}

  status() {
    return this.job ? { ...this.job, running: this.job.finishedAt === null } : { running: false };
  }

  /** Starts a run in the background. Returns false when one is already running. */
  start(ids: number[]): { started: boolean; done?: Promise<void> } {
    if (this.job && this.job.finishedAt === null) return { started: false };
    const job = { id: randomBytes(6).toString('hex'), total: ids.length, done: 0, startedAt: Date.now(), finishedAt: null as number | null };
    this.job = job;
    const done = (async () => {
      const items = await this.load(ids);
      job.total = items.length;
      let next = 0;
      const worker = async () => {
        while (next < items.length) {
          const item = items[next++];
          try {
            await this.save(item.id, await this.check(item.url));
          } catch (error) {
            console.error('[proxy-check] could not check proxy', item.id, error);
          }
          job.done++;
        }
      };
      await Promise.all(Array.from({ length: Math.min(this.atOnce, items.length) }, worker));
    })().catch((error) => console.error('[proxy-check] run failed', error)).finally(() => { job.finishedAt = Date.now(); });
    return { started: true, done };
  }

  async checkOne(id: number): Promise<Health | null> {
    const [item] = await this.load([id]);
    if (!item) return null;
    const health = await this.check(item.url);
    await this.save(id, health);
    return health;
  }
}
