import { createServer, isIP, type Server, type Socket } from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import type { Db } from './db.js';
import { sha256, type Vault } from './crypto.js';
import { openTunnel } from './proxyCheck.js';

/**
 * SOCKS5 relay for leased proxies (RFC 1928 with username/password, RFC 1929).
 * A device logs in with its lease: username = the proxy's name (such as NY-2) or the lease id, password = lease
 * secret. When the server puts a new upstream behind a name, open connections are closed and the same login
 * reconnects through the new one. The relay also records when each proxy last carried traffic, so the server only
 * replaces upstreams while their holder is idle. The relay looks the lease up,
 * opens a tunnel through the real (upstream) proxy and pipes the bytes, so devices never learn the upstream
 * address or login. Ended leases are cut off within `recheckMs`: their open connections are closed.
 */
export interface RelayOptions {
  /** How long a lease lookup is trusted before the database is asked again. */
  cacheMs?: number;
  /** How often open connections are checked against their leases. */
  recheckMs?: number;
  /** Open connections allowed per lease (a browser opens many; this caps abuse). */
  maxConnectionsPerLease?: number;
  connectTimeoutMs?: number;
  log?: (line: string) => void;
}

interface Login { leaseId: string; secretHash: Buffer }
interface Upstream { url: URL; proxyId: number; logins: Login[] }

const LEASE_ID = /^ls_[A-Za-z0-9]{8,40}$/;
const PROXY_NAME = /^[A-Za-z]{2,5}-[1-9]\d{0,5}$/;
/** How often "this proxy carried traffic" is written per proxy. */
const TRAFFIC_WRITE_MS = 30_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;

// SOCKS5 reply codes
const REP = { ok: 0, failure: 1, notAllowed: 2, hostUnreachable: 4, refused: 5, commandNotSupported: 7, addressNotSupported: 8 } as const;

export class LeaseRelay {
  private readonly cache = new Map<string, Upstream | null>();
  private readonly cachedAt = new Map<string, number>();
  private readonly open = new Map<string, Set<Socket>>();
  /** The upstream proxy each lease with open connections was routed through. */
  private readonly routedVia = new Map<string, number>();
  /** Tunnels that reached their target, per lease: only those count as traffic. */
  private readonly tunnels = new Map<string, number>();
  private readonly trafficWritten = new Map<number, number>();
  private timer: NodeJS.Timeout | null = null;
  private readonly opts: Required<RelayOptions>;
  readonly server: Server;

  constructor(private readonly db: Db, private readonly vault: Vault, opts: RelayOptions = {}) {
    this.opts = {
      cacheMs: opts.cacheMs ?? 10_000,
      recheckMs: opts.recheckMs ?? 5_000,
      maxConnectionsPerLease: opts.maxConnectionsPerLease ?? 256,
      connectTimeoutMs: opts.connectTimeoutMs ?? 15_000,
      log: opts.log ?? (() => {}),
    };
    this.server = createServer((socket) => {
      this.handle(socket).catch(() => socket.destroy());
    });
    this.server.on('close', () => this.stopRecheck());
  }

  listen(port: number, host = '0.0.0.0'): Promise<{ address: string; port: number }> {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => {
        this.server.off('error', reject);
        this.timer = setInterval(() => this.recheck().catch(() => {}), this.opts.recheckMs);
        this.timer.unref();
        const a = this.server.address();
        resolve(typeof a === 'object' && a ? { address: a.address, port: a.port } : { address: host, port });
      });
    });
  }

  close(): Promise<void> {
    this.stopRecheck();
    for (const set of this.open.values()) for (const s of set) s.destroy();
    this.open.clear();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  /** Open connections per lease, for status pages and tests. */
  connections(): Record<string, number> {
    return Object.fromEntries([...this.open].map(([id, set]) => [id, set.size]));
  }

  private stopRecheck() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * The upstream behind a login name (a proxy name or a lease id) and the active leases that may log in with it,
   * when the proxy, its source and the user are enabled; otherwise null.
   */
  private async lookup(username: string): Promise<Upstream | null> {
    const at = this.cachedAt.get(username);
    if (at !== undefined && Date.now() - at < this.opts.cacheMs) return this.cache.get(username) ?? null;
    const byName = PROXY_NAME.test(username);
    const rows = await this.db.query(
      `select l.id, l.secret_hash, l.proxy_id, p.url_enc from gkr_leases l
         join gkr_proxies p on p.id = l.proxy_id
         left join gkr_proxy_sources s on s.id = p.source_id
         join gkr_users u on u.id = l.user_id
       where ${byName ? 'p.name = $1' : 'l.id = $1'} and l.state = 'active' and p.enabled and coalesce(s.enabled, true) and u.enabled`,
      [byName ? username.toUpperCase() : username],
    );
    let value: Upstream | null = null;
    if (rows.length && rows[0].url_enc) {
      try {
        value = {
          url: new URL(this.vault.decrypt(rows[0].url_enc)),
          proxyId: Number(rows[0].proxy_id),
          logins: rows.map((r: any) => ({ leaseId: r.id as string, secretHash: Buffer.from(r.secret_hash, 'hex') })),
        };
      } catch {
        value = null;
      }
    }
    this.cache.set(username, value);
    this.cachedAt.set(username, Date.now());
    if (this.cache.size > 10_000) this.prune();
    return value;
  }

  /** The lease whose secret this password is, or null. Every candidate is compared, in constant time each. */
  private static match(upstream: Upstream, password: string): string | null {
    const hash = Buffer.from(sha256(password), 'hex');
    let found: string | null = null;
    for (const login of upstream.logins) {
      if (login.secretHash.length === hash.length && timingSafeEqual(hash, login.secretHash)) found = login.leaseId;
    }
    return found;
  }

  private prune() {
    const old = Date.now() - this.opts.cacheMs;
    for (const [id, at] of this.cachedAt) if (at < old) { this.cachedAt.delete(id); this.cache.delete(id); }
  }

  /**
   * Close the connections of leases that ended, whose proxy, source or user was turned off, or whose name now has
   * another upstream behind it. Also records which proxies are carrying traffic.
   */
  async recheck(): Promise<void> {
    const ids = [...this.open.keys()];
    if (ids.length === 0) return;
    await this.recordTraffic().catch(() => {});
    const rows = await this.db.query(
      `select l.id, l.proxy_id from gkr_leases l
         join gkr_proxies p on p.id = l.proxy_id
         left join gkr_proxy_sources s on s.id = p.source_id
         join gkr_users u on u.id = l.user_id
       where l.id = any(string_to_array($1, ',')) and l.state = 'active' and p.enabled and coalesce(s.enabled, true) and u.enabled`,
      [ids.join(',')],
    );
    const via = new Map(rows.map((r: any) => [r.id as string, Number(r.proxy_id)]));
    let changed = false;
    for (const id of ids) {
      const now = via.get(id);
      if (now !== undefined && now === this.routedVia.get(id)) continue;
      changed = true;
      const set = this.open.get(id);
      if (set) {
        this.opts.log(`relay: lease ${id} ${now === undefined ? 'ended' : 'has a new upstream'}, closing ${set.size} connection(s)`);
        for (const s of set) s.destroy();
      }
      this.open.delete(id);
      this.routedVia.delete(id);
      this.tunnels.delete(id);
    }
    // Logins are cached by name as well as by lease id; start over rather than find every entry that pointed here.
    if (changed) { this.cache.clear(); this.cachedAt.clear(); }
  }

  /** Mark the proxies that carried traffic since the last write (at most every 30 s per proxy). */
  private async recordTraffic(): Promise<void> {
    const now = Date.now();
    const due = new Set<number>();
    for (const [leaseId, n] of this.tunnels) {
      const proxyId = this.routedVia.get(leaseId);
      if (n > 0 && proxyId !== undefined && now - (this.trafficWritten.get(proxyId) ?? 0) >= TRAFFIC_WRITE_MS) due.add(proxyId);
    }
    if (!due.size) return;
    for (const id of due) this.trafficWritten.set(id, now);
    await this.db.query('update gkr_proxies set traffic_at = $2 where id = any($1::bigint[])', [[...due], now]);
  }

  private track(leaseId: string, ...sockets: Socket[]) {
    let set = this.open.get(leaseId);
    if (!set) this.open.set(leaseId, (set = new Set()));
    for (const s of sockets) {
      set.add(s);
      s.once('close', () => {
        set!.delete(s);
        if (set!.size === 0 && this.open.get(leaseId) === set) {
          this.open.delete(leaseId);
          this.routedVia.delete(leaseId);
          this.tunnels.delete(leaseId);
        }
      });
    }
  }

  private async handle(client: Socket): Promise<void> {
    client.setNoDelay(true);
    client.on('error', () => {});
    const read = reader(client, HANDSHAKE_TIMEOUT_MS);
    try {
      // Greeting: VER NMETHODS METHODS...
      const [ver, n] = await read(2);
      if (ver !== 5) return void client.destroy();
      const methods = await read(n);
      if (!methods.includes(2)) {
        client.end(Buffer.from([5, 0xff])); // username/password is the only method offered
        return;
      }
      client.write(Buffer.from([5, 2]));

      // RFC 1929: VER ULEN UNAME PLEN PASSWD
      const [authVer, ulen] = await read(2);
      const username = (await read(ulen)).toString('utf8');
      const [plen] = await read(1);
      const password = (await read(plen)).toString('utf8');
      const login = authVer === 1 && (LEASE_ID.test(username) || PROXY_NAME.test(username)) ? username : null;
      const upstream = login ? await this.lookup(login) : null;
      const leaseId = upstream ? LeaseRelay.match(upstream, password) : null;
      if (!upstream || !leaseId) {
        client.end(Buffer.from([1, 1]));
        return;
      }
      if ((this.open.get(leaseId)?.size ?? 0) >= this.opts.maxConnectionsPerLease) {
        client.end(Buffer.from([1, 1]));
        return;
      }
      client.write(Buffer.from([1, 0]));

      // Request: VER CMD RSV ATYP DST.ADDR DST.PORT
      const [, cmd, , atyp] = await read(4);
      let host: string;
      if (atyp === 1) host = [...(await read(4))].join('.');
      else if (atyp === 3) host = (await read((await read(1))[0])).toString('utf8');
      else if (atyp === 4) host = ipv6(await read(16));
      else return void client.end(reply(REP.addressNotSupported));
      const portBytes = await read(2);
      const port = (portBytes[0] << 8) | portBytes[1];
      if (cmd !== 1) return void client.end(reply(REP.commandNotSupported)); // CONNECT only; no BIND or UDP
      if (!host || port === 0) return void client.end(reply(REP.addressNotSupported));

      this.track(leaseId, client);
      if (!this.routedVia.has(leaseId)) this.routedVia.set(leaseId, upstream.proxyId);
      let remote: Socket;
      try {
        remote = await openTunnel(upstream.url, host, port, this.opts.connectTimeoutMs);
      } catch (error) {
        const msg = (error as Error).message;
        this.opts.log(`relay: ${login} -> ${host}:${port} failed: ${msg}`);
        client.end(reply(/refused/i.test(msg) ? REP.refused : REP.hostUnreachable));
        return;
      }
      if (client.destroyed) return void remote.destroy();
      this.track(leaseId, remote);
      this.tunnels.set(leaseId, (this.tunnels.get(leaseId) ?? 0) + 1);
      remote.once('close', () => {
        const n = (this.tunnels.get(leaseId) ?? 1) - 1;
        if (n > 0) this.tunnels.set(leaseId, n); else this.tunnels.delete(leaseId);
      });
      remote.setNoDelay(true);
      client.write(reply(REP.ok));
      const rest = read.rest();
      if (rest.length) remote.write(rest);
      client.pipe(remote);
      remote.pipe(client);
      const closeBoth = () => { client.destroy(); remote.destroy(); };
      client.once('close', closeBoth);
      remote.once('close', closeBoth);
      remote.on('error', closeBoth);
    } catch {
      client.destroy();
    }
  }
}

const reply = (rep: number) => Buffer.from([5, rep, 0, 1, 0, 0, 0, 0, 0, 0]);

function ipv6(b: Buffer): string {
  const parts: string[] = [];
  for (let i = 0; i < 16; i += 2) parts.push(b.readUInt16BE(i).toString(16));
  const s = parts.join(':');
  return isIP(s) ? s : '';
}

/** Reads exact byte counts from a socket during the handshake; leftover bytes are handed on to the tunnel. */
function reader(socket: Socket, timeoutMs: number) {
  let buf = Buffer.alloc(0);
  let want: { n: number; resolve: (b: Buffer) => void; reject: (e: Error) => void } | null = null;
  let failed: Error | null = null;
  const timer = setTimeout(() => fail(new Error('handshake timed out')), timeoutMs);
  const pump = () => {
    if (want && buf.length >= want.n) {
      const out = buf.subarray(0, want.n);
      buf = buf.subarray(want.n);
      const w = want;
      want = null;
      w.resolve(out);
    }
  };
  const onData = (c: Buffer) => { buf = Buffer.concat([buf, c]); pump(); };
  const fail = (e: Error) => { failed = e; done(); if (want) { const w = want; want = null; w.reject(e); } };
  const done = () => { clearTimeout(timer); socket.off('data', onData); };
  socket.on('data', onData);
  socket.once('close', () => fail(new Error('closed')));
  const read = (n: number) => new Promise<Buffer>((resolve, reject) => {
    if (failed) return reject(failed);
    want = { n, resolve, reject };
    pump();
  });
  read.rest = () => { done(); const r = buf; buf = Buffer.alloc(0); return r; };
  return read;
}
