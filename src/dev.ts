// Local server: `npm run dev`. Uses Supabase when DATABASE_URL is set, otherwise a local PGlite database.
import { serve } from '@hono/node-server';
import { loadConfig } from './config.js';
import type { Db } from './db.js';
import { pgDb } from './db.js';
import { SCHEMA } from './schema.js';
import { createGateway } from './gateway.js';
import { Vault } from './crypto.js';
import { LeaseRelay } from './relay.js';
import { startNameMaintenance } from './maintenance.js';

const cfg = loadConfig();
let db: Db;
if (cfg.databaseUrl) {
  db = pgDb(cfg.databaseUrl);
  console.log('Database: Postgres from DATABASE_URL');
} else {
  const { pgliteDb } = await import('./pglite.js');
  db = await pgliteDb(cfg.pgliteDir);
  console.log(`Database: local PGlite at ${cfg.pgliteDir} (set DATABASE_URL to use Supabase)`);
}
await db.exec(SCHEMA);

const { app, store } = createGateway(cfg, db);
const { keys } = await store.counts();

const server = serve({ fetch: app.fetch, port: cfg.port, hostname: cfg.host }, (info) => {
  console.log(`Gemini key router listening on http://${info.address}:${info.port}`);
  console.log(`  keys: ${keys}   admin: http://${info.address}:${info.port}/admin`);
});

const relay = cfg.relayListen ? new LeaseRelay(db, new Vault(cfg.masterKey), { log: (l) => console.log(l) }) : null;
if (relay && cfg.relayListen) {
  const at = await relay.listen(cfg.relayListen.port, cfg.relayListen.host);
  console.log(`  lease relay (SOCKS5): ${at.address}:${at.port}`);
}
// Named proxies are maintained by the relay process; dev runs it when it runs the relay.
const maintenance = relay ? startNameMaintenance(db, new Vault(cfg.masterKey), cfg, (l) => console.log(l)) : null;

const shutdown = () => {
  console.log('Shutting down…');
  maintenance?.stop();
  relay?.close();
  server.close(() => {
    db.close().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 5_000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
