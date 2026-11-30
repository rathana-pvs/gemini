import { PGlite } from '@electric-sql/pglite';
import type { Db } from './db.js';

/** In-process Postgres for local development and tests (no Supabase needed). */
export async function pgliteDb(dataDir?: string): Promise<Db> {
  const pg = new PGlite(dataDir);
  await pg.waitReady;
  return {
    query: async (text, params = []) => (await pg.query(text, params as any[])).rows as any[],
    exec: async (text) => {
      await pg.exec(text);
    },
    close: () => pg.close(),
  };
}
