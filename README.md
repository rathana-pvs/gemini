# Gemini Key Router

A single gateway for the Gemini API. It holds a pool of API keys, sends each request to the healthiest key, and fails over automatically when a key is rate-limited, out of daily quota, revoked or erroring.

Your apps talk to the gateway with **gateway tokens**. The real Gemini keys never leave the server and are encrypted at rest.

It runs on **Vercel** (free `*.vercel.app` domain with HTTPS) with **Supabase Postgres** holding all state, so every serverless instance shares the same cooldowns and counters. See **[DEPLOY.md](DEPLOY.md)** for the step-by-step guide.

```
apps ──► Vercel function (client token) ──► key selector ──► generativelanguage.googleapis.com
                                              ▲     │
                     Supabase Postgres ───────┘     └─ classify error → cooldown / disable → retry next key
```

## Important: how Gemini quota works

- **Limits are per Google Cloud project, not per key.** Two keys from the same project share one quota. Set the `project` field on each key: the router then shares counters and cooldowns across keys in the same project, so it won't waste retries on a sibling key that will also fail.
- **Follow Google's terms.** Use multiple projects for real separation (teams, workloads, paid plus free overflow) and for resilience. Don't use them to farm free-tier quota. For more throughput, use the paid tier or ask for a quota increase.

## Local development

```bash
npm install
npm run setup        # creates .env with a random MASTER_KEY and ADMIN_TOKEN
npm run dev
```

With `DATABASE_URL` empty, `npm run dev` uses a local database in `data/pglite`, so no Supabase is needed. With `DATABASE_URL` set, it uses Supabase, the same database Vercel uses.

Open `http://127.0.0.1:8787/admin` and sign in with the `ADMIN_TOKEN` from `.env`. Then:

1. **Add keys.** Paste one per line and set the project id, tier and priority (higher priority is used first). Limits are optional; see below.
2. **Create a client token.** You can show it again later, or replace it, from the Clients table.

> Back up `MASTER_KEY`. Without it the stored keys and tokens cannot be decrypted. Vercel must use the same value.

## Using it from apps

Point any Gemini SDK at the gateway and use the gateway token as the "API key":

```bash
curl https://YOUR-PROJECT.vercel.app/v1beta/models/gemini-3.8-flash:generateContent \
  -H "x-goog-api-key: gk-YOUR_CLIENT_TOKEN" -H "content-type: application/json" \
  -d '{"contents":[{"parts":[{"text":"Hello"}]}]}'
```

```js
// @google/genai
const ai = new GoogleGenAI({ apiKey: 'gk-…', httpOptions: { baseUrl: 'https://YOUR-PROJECT.vercel.app' } });
```

```python
# OpenAI SDK, via Gemini's OpenAI-compatible endpoint
client = OpenAI(api_key="gk-…", base_url="https://YOUR-PROJECT.vercel.app/openai/v1")
client.chat.completions.create(model="gemini-3.8-flash", messages=[{"role": "user", "content": "Hi"}])
```

Routes: `/v1beta/*` and `/v1/*` (native, streaming included), `/v1beta/openai/*` and the alias `/openai/v1/*` (OpenAI-compatible). The client token is accepted as `x-goog-api-key`, `Authorization: Bearer`, or `?key=`.

## How routing works

For every request, the selector:

1. skips keys that are paused, invalid, or have an open circuit breaker
2. skips keys whose **project** is cooling down or out of daily quota **for that model**
3. skips keys that would go over the RPM/TPM/RPD limits you configured
4. ranks the rest by **priority**, then **remaining headroom**, then **least recently used**

When a call fails, the router reacts as follows:

| Upstream response | Router action |
|---|---|
| `429` per-minute | Project cools down for that model for Google's `retryDelay` (default 60s), then retry on another key |
| `429` per-day / `limit: 0` | Project marked exhausted for that model until midnight Pacific, then retry |
| `400/403` API key invalid, blocked, or service disabled; `401` | Key marked **invalid** until you re-enable or test it in the admin UI, then retry |
| `503` overloaded | Backoff and retry on another key. If a fallback model is set, switch to it after 2 tries (default: `gemini-3.8-flash` and `gemini-3.5-flash` → `gemini-3.5-flash-lite`; change it with `FALLBACK_MODELS`). The response then carries an `x-gateway-fallback-model` header. Does not trip the breaker |
| `500/502/504`, network error | Backoff and retry. After `BREAKER_THRESHOLD` failures in a row the key's breaker opens (30s, 60s, … up to 10 min) |
| other `4xx` | Returned to the client unchanged, with no retry, because the request itself is wrong |

If no key is available, the request waits up to `QUEUE_MAX_WAIT_MS` for one to free up. After that it gets `429` with a `Retry-After` header. Streaming responses are passed through as they arrive. Failover can only happen before the first byte is sent.

Each request makes two quick database calls before going to Gemini: pick a key, then reserve it. Token usage is read from `usageMetadata.totalTokenCount` (or `usage.total_tokens`) when the response ends and stored per day, key, client and model.

## Optional per-key limits

Without limits, the router relies on Google's 429 responses. If you add your tier's limits, it can spread load *before* hitting them:

```json
{ "default": { "rpm": 10, "tpm": 250000, "rpd": 250 },
  "gemini-3.8-flash": { "rpm": 5, "rpd": 100 } }
```

Counters are shared through the database. Two requests arriving at exactly the same moment can both take the last slot; when that happens, Google's 429 catches it and the router fails over.

## Admin API

All admin API routes need `Authorization: Bearer $ADMIN_TOKEN`.

| Method | Path | |
|---|---|---|
| GET | `/admin/api/keys` | status, cooldowns, live counters, today's usage |
| POST | `/admin/api/keys` | `{key, label?, project?, tier?, priority?, limits?}` or `{keys:[…]}` |
| PATCH | `/admin/api/keys/:id` | update fields; `{"enabled":true}` also clears an invalid mark |
| DELETE | `/admin/api/keys/:id` | |
| POST | `/admin/api/keys/:id/reset` | clear cooldown, exhausted mark and breaker for the key's project |
| POST | `/admin/api/keys/:id/test` | check the key with a `models.list` call (uses no generation quota) |
| GET/POST/PATCH/DELETE | `/admin/api/clients[/:id]` | manage gateway tokens (`{name, rpm?}`) |
| GET | `/admin/api/clients/:id/token` | show a client's token again |
| POST | `/admin/api/clients/:id/regenerate` | issue a new token (the old one stops working) |
| GET | `/admin/api/usage?day=YYYY-MM-DD` | usage by client and by model |

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | local server with auto-reload |
| `npm run db:setup` | create the tables in Supabase (`DATABASE_URL`); safe to re-run |
| `npm run db:import-sqlite` | copy keys, clients and usage from the old `data/gateway.db` |
| `npm test` | end-to-end tests against a mock Gemini upstream (in-process Postgres) |
| `npm run typecheck` | TypeScript check |

## Limitations

- **Files API / cached content** belong to one project. A request that references an uploaded file only works on keys from that project. File uploads (`/upload/…`) are not proxied.
- **Vercel's free plan** limits each request to 300s, and the plan is for non-commercial use. **Supabase's free plan** pauses a project after a week without activity.
- Client revocations (disable, delete, new token) reach every instance within 10 seconds.

## Outbound proxy pool

Open **Admin → Proxies** to add HTTP(S) proxy URLs, set priorities, or disable and remove entries.
For Basic authentication, use a URL such as `http://username:password@proxy.example.com:8080`
with percent-encoded credentials. The full URL is encrypted with `MASTER_KEY`.
The dashboard displays only the scheme, host and port.

Set `USE_PROXY_POOL=true` to send Gemini calls through the pool. The gateway prefers higher
priorities and rotates among equal-priority entries by least recent use. If a connection fails
before response headers, that proxy cools down for 30 seconds and the gateway can try another.
With routing enabled, an empty or unavailable pool returns HTTP 503.

For Webshare, set `WEBSHARE_API_KEY` on the server, then select **Import from Webshare**.
It imports valid direct endpoints from the default plan. Repeating the import skips identical
URLs and leaves existing entries in place. Remove stale entries in the dashboard.
For a Webshare backbone endpoint, add its URL manually.

Existing Supabase deployments need the new table before using the Proxies tab. Apply the
updated `supabase/schema.sql` or run `npm run db:setup` against the deployment database.
Local development applies the schema on startup.
