// Create / update the tables in the database at DATABASE_URL (Supabase). Safe to re-run.
import { pgDb } from '../src/db.js';
import { SCHEMA } from '../src/schema.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Set DATABASE_URL in .env first (Supabase → Connect → Transaction pooler).');
  process.exit(1);
}
const db = pgDb(url);
await db.exec(SCHEMA);
await db.close();
console.log('Schema applied.');
