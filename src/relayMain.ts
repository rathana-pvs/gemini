// Standalone SOCKS5 relay for leased proxies: `npm run relay`. Run it on a VPS (Vercel cannot hold TCP connections).
// Needs the same MASTER_KEY and DATABASE_URL as the gateway. Devices connect to RELAY_HOST:RELAY_PORT.
import { Vault } from './crypto.js';
import { pgDb } from './db.js';
import { LeaseRelay } from './relay.js';
import { parseListen } from './config.js';

const masterKey = process.env.MASTER_KEY ?? '';
const databaseUrl = process.env.DATABASE_URL ?? '';
if (masterKey.length < 16) throw new Error('MASTER_KEY must be set: the same value the gateway uses.');
if (!databaseUrl) throw new Error('DATABASE_URL must be set: the same database the gateway uses.');

const listen = parseListen(process.env.RELAY_LISTEN || `0.0.0.0:${process.env.RELAY_PORT || 1080}`);
const db = pgDb(databaseUrl);
const relay = new LeaseRelay(db, new Vault(masterKey), { log: (line) => console.log(line) });
const at = await relay.listen(listen.port, listen.host);
console.log(`Lease relay (SOCKS5) listening on ${at.address}:${at.port}`);
if (!process.env.RELAY_HOST) console.log('  Set RELAY_HOST on the gateway to this server\'s public address so leases point here.');

const shutdown = () => {
  console.log('Shutting down…');
  relay.close().finally(() => db.close().finally(() => process.exit(0)));
  setTimeout(() => process.exit(0), 5_000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
