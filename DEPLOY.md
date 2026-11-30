# Deploy to Vercel + Supabase

About 15 minutes. You need a free [Supabase](https://supabase.com) account and a free [Vercel](https://vercel.com) account.

## 1. Create the Supabase database

1. In Supabase, click **New project**.
   - **Region:** *Southeast Asia (Singapore)*. It must match the Vercel region (`sin1` in `vercel.json`), so each database call takes only a few milliseconds.
   - Set a database password and save it.
2. When the project is ready, click **Connect** at the top, then choose **Transaction pooler**. Copy that URI. It looks like:
   ```
   postgresql://postgres.abcdefgh:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres
   ```
   Replace `[YOUR-PASSWORD]` with your database password. Use the **transaction pooler** (port `6543`), not the direct connection, because serverless functions open many short connections.

## 2. Create the tables and move your current data

Put the URI into `.env`:

```
DATABASE_URL=postgresql://postgres.abcdefgh:your-password@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres
```

Then run:

```bash
npm run db:setup
```

```bash
npm run db:import-sqlite
```

The first command creates the tables. The second copies the keys and clients you already added locally from `data/gateway.db` into Supabase. It's safe to run twice.

> Instead of `db:setup`, you can paste `supabase/schema.sql` into Supabase → **SQL Editor** → Run.

Optional check: `npm run dev` now uses Supabase. Open http://127.0.0.1:8787/admin and your keys should be there.

## 3. Deploy to Vercel

Install the Vercel CLI and log in. This opens your browser.

```bash
npm i -g vercel
```

```bash
vercel login
```

Link the project. Answer the prompts; the defaults are fine. Vercel detects Hono automatically.

```bash
vercel link
```

Add the three secrets to the production environment. Each command asks you to paste the value. Copy the values from your `.env`, using the **same** `MASTER_KEY` and `ADMIN_TOKEN`:

```bash
vercel env add MASTER_KEY production
```

```bash
vercel env add ADMIN_TOKEN production
```

```bash
vercel env add DATABASE_URL production
```

Deploy:

```bash
vercel --prod
```

The output ends with your URL, e.g. `https://gemini-key-router.vercel.app`.

> You can also push this folder to a GitHub repo and import it in the Vercel dashboard. In that case add the three environment variables under **Settings → Environment Variables** before the first deploy. `.env` and `data/` are kept out of the upload by `.gitignore` and `.vercelignore`.

## 4. Check it

- `https://YOUR-PROJECT.vercel.app/health` should show `{"ok":true,"keys":…}`.
- `https://YOUR-PROJECT.vercel.app/admin`: sign in with `ADMIN_TOKEN`.
- Send a test request with a client token:
  ```bash
  curl https://YOUR-PROJECT.vercel.app/v1beta/models/gemini-2.5-flash:generateContent \
    -H "x-goog-api-key: gk-YOUR_CLIENT_TOKEN" -H "content-type: application/json" \
    -d '{"contents":[{"parts":[{"text":"Hello"}]}]}'
  ```

## Updating later

Run `vercel --prod` again, or push to GitHub if you connected a repo. If a future version changes `src/schema.ts`, run `npm run db:setup` once.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `/health` gives a 500 | Open Vercel → Project → **Logs**. Usually an environment variable is missing; redeploy after adding it. |
| Keys show "cannot be decrypted" in the logs | `MASTER_KEY` in Vercel differs from the one used when the keys were added. |
| `Tenant or user not found` / connection errors | Wrong `DATABASE_URL`: use the transaction pooler URI and your real database password. |
| Everything stops after a quiet week | The free Supabase project paused. Restore it in the Supabase dashboard. |
