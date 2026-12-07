import type { Db } from './db.js';
import type { Vault } from './crypto.js';
import { NamedProxies } from './names.js';
import { ProxyPool } from './proxyPool.js';
import { ProxyChecker } from './proxyCheck.js';

const MAINTAIN_MS = 60_000;

/**
 * Background work for named proxies, run by the long-lived relay process (Vercel can't run timers):
 * every minute move names off dead or replaced upstreams (once their holder is idle) and name new healthy proxies;
 * every `checkMs` health-check named proxies and spares, so dead ones are noticed.
 */
export function startNameMaintenance(db: Db, vault: Vault, cfg: { leaseCoolingMs: number; nameIdleMs: number; nameCheckMs: number },
  log: (line: string) => void = () => {}) {
  const names = new NamedProxies(db, cfg);
  const pool = new ProxyPool(db, vault);
  const checker = new ProxyChecker((ids) => pool.urls(ids), (id, health) => pool.saveHealth(id, health));
  let busy = false;

  const maintain = async () => {
    if (busy) return;
    busy = true;
    try {
      const out = await names.maintain();
      for (const m of out.replaced) log(`names: ${m.name} moved from proxy ${m.from} to ${m.to}`);
      if (out.named.length) log(`names: new ${out.named.join(', ')}`);
    } catch (error) {
      log(`names: maintenance failed: ${(error as Error).message}`);
    } finally {
      busy = false;
    }
  };
  const check = async () => {
    try {
      // Named proxies, plus enabled unnamed ones the provider still lists (spares and proxies waiting for a name).
      const rows = await db.query(
        `select id from gkr_proxies where name is not null or (enabled and missing_since is null and holder_user_id is null)`,
      );
      const run = checker.start(rows.map((r: any) => Number(r.id)));
      if (run.started) {
        await run.done;
        await maintain();
      }
    } catch (error) {
      log(`names: health check failed: ${(error as Error).message}`);
    }
  };

  const timers = [setInterval(maintain, MAINTAIN_MS)];
  if (cfg.nameCheckMs > 0) timers.push(setInterval(check, cfg.nameCheckMs));
  for (const t of timers) t.unref();
  void maintain();
  return { stop: () => timers.forEach(clearInterval), maintain, check };
}
