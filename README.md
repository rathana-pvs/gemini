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
| GET | `/admin/api/usage?day=YYYY-MM-DD` | usage by user, by client or device, and by model |
| GET/POST/PATCH/DELETE | `/admin/api/users[/:id]` | manage users (`{name, email?, enabled?, max_proxies?}`); deleting a user removes their devices |
| POST | `/admin/api/users/:id/revoke-leases` | end every active lease of the user (`{note?}`); the user stays enabled |
| GET | `/admin/api/billing?from=&to=&user_id=` | proxy time per user and per proxy between two epoch-ms times (at most 400 days) |
| POST | `/admin/api/users/:id/enrollments` | one-time device enrollment code (`{hours?}`, default 24) |
| GET/PATCH/DELETE | `/admin/api/devices[/:id]` | list (`?user_id=`), rename, disable (`{name?, enabled?, rpm?}`) or remove devices |

## Users and devices

Each anti_bot_browser install is a **device** that belongs to a **user**. Usage is recorded per device, and so per user.

1. In the admin UI, open **Users & devices**, add a user and choose **Enrollment code**.
2. On the PC, exchange the code once for a device token:
   ```bash
   curl -X POST https://YOUR-SERVER/api/devices/enroll -H 'content-type: application/json' \
     -d '{"code":"en-…","pc_id":"<id from data/pc_identity.json>","name":"Office PC"}'
   ```
   The answer contains a `dv-…` token. It's stored only as a hash and can't be shown again. Enrolling the same `pc_id` again under the same user keeps the device and replaces its token.
3. The device uses that token like any gateway token (as `x-goog-api-key` or `Bearer`). `GET /api/me` returns its user and device.

4. The client reports what the PC runs with `PUT /api/me/inventory`: `{phones: [{id, label, model?, android?, accounts, last_seen?, status?, busy?}], accounts: {browser, phone}, account_list?: [{id, name, phone, stage, reason, lease}], leases: {<lease id>: {browser, phones: {<phone id>: n}}}}`. `status` is the phone's ADB state (`online`, `offline`, `unauthorized`, `disconnected`); `stage` is the account's health (`new`, `warming_up`, `ready`, `resting`, `attention`, `on_hold`). anti_bot_browser reports only accounts that use a leased proxy from this server, and only the phones they run on; accounts on other proxies stay on the PC. It sends the report after connecting, leasing and syncing, and every 5 minutes. Phone and account ids are hashes made on the PC, never serials. Leases the user doesn't hold are dropped from the report. **Users & devices** shows the latest report as a tree (user → PC → phone) with phone status and each account's stage.

Disabling a user disables all of their devices. Other serverless instances pick up revocations within 10 seconds.

## Testing against real Postgres

`npm test` uses an in-process PGlite database. Production uses postgres.js against Supabase, which behaves differently in places (for example, JSON parameters). Before deploying database changes, also run the suite against a throwaway Postgres; it drops and recreates the gateway's tables there:

```bash
docker run -d --rm --name gkr-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:17-alpine
TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/postgres npm test
```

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

## Proxy pool and leases

Proxies are for customers only. The gateway always calls Gemini directly. Manage them in **Admin → Proxies**.

**Sources.** Every proxy belongs to a source, shown in the tree on the left (choose **+** to add one):
- **Webshare**: a Webshare account, kept in sync through its API key (encrypted, shown by its last four characters). **Sync from Webshare** adds new proxies and marks proxies the plan no longer lists as removed. Proxy-list plans import direct IP endpoints. Rotating and residential plans list nothing in direct mode, so the sync falls back to backbone mode, where each proxy is reached through `p.webshare.io` with its own username. Webshare proxies answer both HTTP and SOCKS5; the source's protocol picks one.
- **Manual**: paste proxies, one per line: `host:port:user:pass`, `user:pass@host:port`, `host:port`, or a full `http://`, `https://` or `socks5://` URL. Lines without a scheme use the source's protocol. Full URLs are encrypted with `MASTER_KEY`; the dashboard shows only scheme, host and port.

Deleting a source deletes its proxies and ends their leases. A `WEBSHARE_API_KEY` environment variable appears as a "Webshare (server)" source.

**Folders** are automatic, as in anti_bot_browser: **Used** (held by a user), **Available**, and **Poor proxy** (can't connect, a speed test timed out, disabled, or no longer listed by the provider). Poor proxies are never leased. Speeds under 1 Mbps show as *slow* but stay in Available.

**Checks.** **Check proxies** checks the selected proxies, or the source or folder in view, eight at a time in the background. Each check opens a tunnel through the proxy (HTTP CONNECT or SOCKS5), looks up the exit IP, country, city and timezone (ipwho.is), and times a download and an upload (speed.cloudflare.com). Results show as latency, location and a grade: good, slow, timed out or dead. A located exit fills in the proxy's country when the provider gave none. Checks run from this server, which is also where the relay sends customer traffic from. On Vercel a background check can be cut off when the function ends, so run checks on a long-running server.

**Accounts per proxy.** A proxy belongs to one user at a time. Up to *accounts per proxy* of that user's profiles share it (default 1, set at the top of the Proxies page; a source can override it). New profiles fill a proxy the user already holds before taking another. A proxy with room for another account is counted as such. Another user never joins it, even when it has room.

**Leases.** A device asks for a proxy for one of its profiles:

| Method | Path (device token) | |
|---|---|---|
| GET | `/api/proxies/leases` | this user's active leases |
| GET | `/api/proxies/cities` | cities with named proxies, and how many this user could take now |
| GET | `/api/proxies/names?city=NY` | names this user could take now, and the ones they hold |
| POST | `/api/proxies/leases` | `{profile_id}` plus one of `city` (any free name there, such as `NY`), `name` (such as `NY-2`) or `country` (unnamed proxies, for older clients). Asking again for the same profile returns the same lease |
| GET | `/api/proxies/leases/:id` | one lease, active or ended |
| POST | `/api/proxies/leases/:id/move` | `{profile_id, device_id?}`, to another profile or another device of the same user |
| POST | `/api/proxies/leases/:id/swap` | `{country?}`, give up this proxy and get a different one for the same profile |
| DELETE | `/api/proxies/leases/:id` | release |

Rules:
- A proxy belongs to at most one user, and a device profile holds at most one proxy. Claims lock the proxy row, so racing requests can't give a proxy to two users.
- A released proxy rests for `LEASE_COOLING_HOURS` (default 24) before another user can lease it. The user who released it can take it back at once, and is offered proxies they held before first.
- **Proxy limit.** A user's `max_proxies` caps how many proxies they hold at once (profiles sharing one proxy count once; empty means no limit, 0 blocks new leases). At the limit a lease request gets `409` with a message; racing requests never go past it. Lowering the limit ends no leases. Devices see `proxies: {held, max}` in `GET /api/me`.
- **Proxy time** (for billing) runs from a lease's start to its end, cut to the period asked for. One user's leases on one proxy are merged first, so overlapping profiles are counted once. **Admin → Proxy provider → Proxy customers** lists every user's limit, proxies held and proxy time for this month and last month; **Open** shows one user's active leases, time by proxy and ended leases, and **Set limit** changes `max_proxies`. **Users & devices** is only for users, PCs, phones and accounts.
- Disabling or deleting a proxy, revoking a lease, or deleting a user ends the affected leases. Every change is kept in the lease history (**Admin → Leases → History**).
- A lease answer carries a SOCKS5 login for the relay (`RELAY_HOST`, `RELAY_PORT`; username = the proxy's name such as `NY-2`, or the lease ID for unnamed proxies; password = lease secret). `LEASE_UPSTREAM_CREDENTIALS=true` also returns the upstream proxy URL, for testing only.

**The relay.** Devices never see the upstream proxies: they connect to the server's SOCKS5 relay with their lease login, and the relay forwards through the real proxy.

- Vercel can't hold TCP connections, so run the relay on a VPS with the same `MASTER_KEY` and `DATABASE_URL` as the gateway:
  ```bash
  npm install
  npm run relay        # listens on 0.0.0.0:1080, or RELAY_LISTEN=host:port
  ```
  Open that port in the firewall, then set `RELAY_HOST` (the VPS's public address) and `RELAY_PORT` on the gateway so leases point there. Keep it running with systemd, pm2 or Docker.
- Locally, `RELAY_LISTEN=127.0.0.1:1080 RELAY_HOST=127.0.0.1 npm run dev` runs the relay inside the dev server.
- Only active leases get through. Revoking a lease, ending it, or disabling its proxy, source or user closes its open connections within about 5 seconds.
- TCP only (SOCKS5 `CONNECT`); at most 256 open connections per lease.

**Named proxies.** Users see names such as `NY-2`, never the IP. Manage them in **Admin → Proxy names**.
- A name is permanent and global, and its number is never reused. The city comes from the proxy's last check through the city codes table (editable), or from a city code set on the proxy.
- Healthy unnamed proxies beyond the *spares per city* (default 1) get names automatically. Spares replace dead names.
- When the proxy behind a name is down, or you choose **Replace when idle**, the name moves to a spare of the same city once its user has had no relay traffic for `NAME_IDLE_MINUTES` (default 10). The user keeps the name and login. **Replace now** moves it at once and drops open connections. With no spare in the city the name shows as down; it never moves to another city.
- The relay process does this every minute, and health-checks named and spare proxies every `NAME_CHECK_MINUTES` (default 30). **Run now** does one pass.

Name admin API (under `/admin/api/names`): `GET /` (settings, cities, cities without a code, names with the proxy behind each), `PATCH /settings` (`{sparesPerCity?, autoName?, cityCodes?}`), `POST /` (`{city, proxyId?}`), `POST /maintain`, `POST /:name/replace` (`{force?}`), `DELETE /:name` (only when no one holds it).

Admin API: `GET /admin/api/leases?state=active|ended&user_id=`, `GET /admin/api/leases/:id/events`, `POST /admin/api/leases/:id/revoke` (`{note?}`).

Proxy admin API (under `/admin/api/proxies`): `GET /` (proxies with folder, holder and last check; sources with counts; totals; check status), `PATCH /settings` (`{accountsPerProxy}`), `POST /sources` (`{name, provider: manual|webshare, protocol?, accountsPerProxy?, apiKey?}`), `PATCH|DELETE /sources/:id`, `POST /sources/:id/sync`, `POST /sources/:id/import` (`{text, country?}`), `POST /check` (`{ids}`, `{folder}`, `{sourceId}` or nothing), `GET /check`, `POST /:id/check`, `POST /` (`{url, sourceId?, label?, country?, priority?}`), `PATCH|DELETE /:id`, `POST /bulk` (`{ids, action: enable|disable|delete}`).

Existing Supabase deployments need the new tables before using these pages. Apply the
updated `supabase/schema.sql` or run `npm run db:setup` against the deployment database.
Local development applies the schema on startup.
