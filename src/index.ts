// Vercel entrypoint (zero-config Hono): Vercel detects src/index.ts and serves the default export.
import { Hono } from 'hono';
import { loadConfig } from './config.js';
import { pgDb } from './db.js';
import { createGateway } from './gateway.js';

const app = new Hono();

try {
  const cfg = loadConfig();
  if (!cfg.databaseUrl) throw new Error('DATABASE_URL must be set (Supabase transaction pooler connection string).');
  const { app: gateway } = createGateway(cfg, pgDb(cfg.databaseUrl));
  app.route('/', gateway);
} catch (err) {
  // Configuration problem (e.g. a missing environment variable). Answer every request with the
  // reason instead of crashing, so it is visible without digging through logs. Messages name the
  // variable only, never its value.
  const message = err instanceof Error ? err.message : String(err);
  console.error('[startup]', message);
  app.all('*', (c) =>
    c.json(
      {
        error: {
          code: 500,
          status: 'MISCONFIGURED',
          message,
          hint: 'Vercel → Project → Settings → Environment Variables, then redeploy.',
        },
      },
      500,
    ),
  );
}

export default app;
