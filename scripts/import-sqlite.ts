// One-off: copy keys, clients and usage from the old SQLite database (data/gateway.db)
// into Postgres (DATABASE_URL, i.e. Supabase) — or into local PGlite if DATABASE_URL is unset.
// Encrypted values are copied as-is, so MASTER_KEY in .env must be the same one used before.
// Safe to re-run: rows that already exist are skipped.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { type Db, pgDb } from '../src/db.js';
import { SCHEMA } from '../src/schema.js';

const src = process.argv[2] ?? './data/gateway.db';
if (!existsSync(src)) {
  console.error(`SQLite file not found: ${src}`);
  process.exit(1);
}
const old = new DatabaseSync(src, { readOnly: true });

let db: Db;
if (process.env.DATABASE_URL) {
  db = pgDb(process.env.DATABASE_URL);
  console.log('Target: DATABASE_URL');
} else {
  const { pgliteDb } = await import('../src/pglite.js');
  const dir = process.env.PGLITE_DIR || './data/pglite';
  db = await pgliteDb(dir);
  console.log(`Target: local PGlite at ${dir} (stop "npm run dev" first)`);
}
await db.exec(SCHEMA);

const hasCol = (table: string, col: string) =>
  (old.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === col);

const keyMap = new Map<number, number>();
let keysAdded = 0;
for (const k of old.prepare('SELECT * FROM api_keys ORDER BY id').all() as any[]) {
  const rows = await db.query(
    `insert into gkr_keys (label, key_enc, key_hash, key_last4, project, tier, priority, limits, enabled, invalid_reason, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
     on conflict (key_hash) do update set key_hash = excluded.key_hash
     returning id, (xmax = 0) as inserted`,
    [k.label, k.key_enc, k.key_hash, k.key_last4, k.project, k.tier, k.priority, k.limits || '{}', !!k.enabled, k.invalid_reason, k.created_at],
  );
  keyMap.set(Number(k.id), Number(rows[0].id));
  if (rows[0].inserted) keysAdded++;
}

const clientMap = new Map<number, number>();
let clientsAdded = 0;
const withEnc = hasCol('clients', 'token_enc');
for (const c of old.prepare('SELECT * FROM clients ORDER BY id').all() as any[]) {
  const rows = await db.query(
    `insert into gkr_clients (name, token_hash, token_enc, rpm, enabled, created_at)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (token_hash) do update set token_hash = excluded.token_hash
     returning id, (xmax = 0) as inserted`,
    [c.name, c.token_hash, withEnc ? c.token_enc : null, c.rpm, !!c.enabled, c.created_at],
  );
  clientMap.set(Number(c.id), Number(rows[0].id));
  if (rows[0].inserted) clientsAdded++;
}

let usageRows = 0;
for (const u of old.prepare('SELECT * FROM usage_daily').all() as any[]) {
  const keyId = keyMap.get(Number(u.key_id));
  const clientId = clientMap.get(Number(u.client_id));
  if (keyId === undefined || clientId === undefined) continue;
  await db.query(
    `insert into gkr_usage (day, key_id, client_id, model, requests, tokens, errors)
     values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing`,
    [u.day, keyId, clientId, u.model, u.requests, u.tokens, u.errors],
  );
  usageRows++;
}

await db.close();
old.close();
console.log(`Imported ${keysAdded} new key(s), ${clientsAdded} new client(s), ${usageRows} usage row(s).`);
console.log(`(${keyMap.size} keys and ${clientMap.size} clients found in ${src}.)`);
