// Vercel entrypoint (zero-config Hono): Vercel detects src/index.ts and serves the default export.
import { Hono } from 'hono';
import { loadConfig } from './config.js';
import { pgDb } from './db.js';
import { createGateway } from './gateway.js';

const cfg = loadConfig();
if (!cfg.databaseUrl) throw new Error('DATABASE_URL must be set (Supabase transaction pooler connection string).');

const { app: gateway } = createGateway(cfg, pgDb(cfg.databaseUrl));

const app = new Hono();
app.route('/', gateway);

export default app;
