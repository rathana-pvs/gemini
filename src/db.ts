import postgres from 'postgres';

/** Minimal SQL interface so production (Supabase via postgres.js) and tests (PGlite) share code. */
export interface Db {
  query<T = any>(text: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * Connect to Postgres. On Vercel use Supabase's *transaction pooler* URL (port 6543);
 * prepared statements are off because the pooler does not support them.
 */
export function pgDb(url: string): Db {
  const sql = postgres(url, {
    prepare: false,
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {}, // hide "already exists, skipping" notices from the idempotent schema
  });
  return {
    query: async (text, params = []) => (await sql.unsafe(text, params as any[])) as any,
    exec: async (text) => {
      await sql.unsafe(text);
    },
    close: () => sql.end({ timeout: 5 }),
  };
}
