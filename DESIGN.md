# Central Server — Design (draft)

The central server for anti_bot_browser. It does three jobs:

1. **AI gateway**: rotates a pool of Gemini keys (today's router), with usage charged to a user and device.
2. **Proxy provider**: imports upstream proxies (Webshare or added by hand), leases each one to exactly one user, and **relays** all traffic through its own SOCKS5 server, so upstream logins never leave the server.
3. **Usage ledger**: records who used what (lease time, bytes, tokens), for pay-as-you-go billing.

Status: phases 1 (identity), 2 (leasing), 3 (relay) and 5 (anti_bot_browser client) are built, plus proxy sources, automatic folders, health checks and accounts-per-proxy sharing within one user. Phase 4 (ledger and billing) is skipped for now, except per-user proxy limits (`gkr_users.max_proxies`) and proxy time per user, which are built. Proxy time is computed from lease history; deleting a user deletes their leases, so it goes too. Decisions made: relay through the server; proxies are for customers only, and the gateway calls Gemini directly (the old outbound proxy routing was removed). Open items are marked **(default)** and can be changed.

---

## 1. Why the relay changes the hosting

Vercel functions can't hold a long-lived TCP listener, so the SOCKS5 relay has to run on a server we control.

```
                       ┌──────────────────────── VPS (Docker Compose) ───────────────────────┐
 anti_bot_browser PC   │                                                                      │
 ┌──────────────────┐  │  ┌──────────────┐   HTTPS   ┌─────────────────┐                      │
 │ manager backend  │──┼─►│ API + admin  │──────────►│ Gemini key pool │──► Google Gemini     │
 │  (device token)  │  │  │  (Hono)      │           └─────────────────┘                      │
 └──────────────────┘  │  └──────┬───────┘                                                    │
 ┌──────────────────┐  │         │ Postgres (Supabase or local)                               │
 │ profile container│  │  ┌──────▼───────┐  CONNECT / SOCKS5   ┌───────────────────┐          │
 │  tun2socks ──────┼──┼─►│ SOCKS5 relay │────────────────────►│ upstream proxy    │──► web   │
 │  lease user:pass │  │  │  (Node)      │                     │ (Webshare/manual) │          │
 └──────────────────┘  │  └──────────────┘                     └───────────────────┘          │
                       └──────────────────────────────────────────────────────────────────────┘
```

**(default)** Run everything on one VPS with Docker Compose: API, admin, relay, and optionally Postgres. Keeping Supabase as the database also works. Vercel is no longer required. The API could stay there, but then two deployments have to be kept in sync.

This fits what the containers already do: `container/entrypoint.sh` runs `tun2socks -proxy socks5://USER:PASS@IP:PORT`. A lease simply becomes a `relay-host:port` with a per-lease username and password. No container changes are needed.

---

## 2. Identity

```
user ──< device ──< profile
  │        │
  │        └─ device token (one per PC; pc_identity.json id + name)
  └─ user account (admin creates it; owns balance, limits, leases)
```

- **user**: the paying customer. Proxies and billing belong here.
- **device**: one anti_bot_browser install (a PC). It registers with a one-time enrollment code from the admin and gets a `dv-…` device token. This replaces today's anonymous `gk-…` client tokens. Old tokens keep working as "legacy clients" until they are removed.
- **profile**: reported by the device (`profile_id` such as `001`). The server stores it only to show who holds a lease. It never trusts it for authorization.

Every request is recorded with `(user, device, profile?)`.

---

## 3. Proxy leasing (the core rule)

> **A proxy is held by at most one user at a time, enforced by the database.**
> **(default)** Within that user, a lease is bound to **one profile**, matching anti_bot_browser's current 1-proxy-per-profile model. The user can move it to another of their own profiles or devices.

### Lease lifecycle
```
available ──lease──► active ──release──► cooling (default 24h) ──► available
                       │                     ▲
                       ├──swap (unhealthy)───┘ (old one goes to cooling, a new one is leased)
                       └──revoke (admin / upstream gone / unpaid) ──► cooling
```
- `cooling` stops a proxy from passing straight from user A to user B. Its length is a setting.
- Upstream disappeared (dropped by a Webshare sync): the lease is revoked, the relay drops its connections, and the device is notified on its next poll. With auto-swap on, a replacement is leased.
- A lease also remembers the user's **history**. **(default)** When a user asks again, the server prefers a proxy they had before (same IP, so the account looks stable), if it is free.

### Concurrency
`unique (proxy_id) where state = 'active'` on `gkr_leases`. Two requests that race for the same proxy: one insert wins and the other retries with the next candidate. The same pattern is used for key reservations today.

### Selection when leasing
Filters: country/region asked for, protocol support, healthy, not cooling, not banned for this user. Ranking: previously held by this user → lowest latency → least total lease time (spreads wear).

---

## 3a. Named proxies (built)

Users see names such as `NY-2`, never the IP. The server stays in the middle and can change the IP behind a name.

- **A name is permanent and global.** Everyone calls the same proxy `NY-2`. Numbers only go up per city (`gkr_name_seq`), so a name is never reused, even after it is deleted.
- **The name lives on the upstream proxy currently behind it** (`gkr_proxies.name`, `name_city`). Replacing the upstream moves the name, with its holder count and active leases, to another proxy in one statement (the unique constraint on `name` is deferred for that). The lease login stays the same.
- **City codes.** A proxy's city comes from its last health check (`health.city`) through an editable table (`New York City → NY`, `Los Angeles → LA`, …), or from a code the admin sets on the proxy (`city_code`). Proxies in a city with no code get no name; the admin page lists those cities.
- **Spares.** The admin sets how many healthy unnamed proxies to keep per city (default 1). With auto naming on, healthy proxies beyond the spares get the next name automatically. Deleting a name keeps its proxy as a spare (`auto_name = false`).
- **Getting a proxy.** Auto mode `{city: "NY"}` takes any free NY name (good before slow, then random). By name `{name: "NY-2"}` takes that one, or says why not: in use, down, or resting. Nothing free in the city: `503 No free proxy in NY`. **It never falls back to another city.** Spares are never handed out directly.
- **Replacement** happens when a name's proxy is down (disabled, dropped by the provider, or checked dead or timed out) or the admin asks for it. It waits until the name's user has been idle: no relay traffic for `NAME_IDLE_MINUTES` (default 10). The relay records traffic per proxy (`traffic_at`, written at most every 30 s while a tunnel is open). The spare must be healthy, in the same city, and not resting for another user. The old proxy rests (cooling) and becomes unnamed. **Replace now** (admin) skips the idle wait; the relay then closes the open connections within 5 s, and the client reconnects with the same login through the new IP.
- **No spare in the city:** the name stays down (the lease shows `down: true`). The user can pick another name or use auto mode. The name is fixed once a spare appears.
- Disabling or deleting a named proxy, or deleting its source, moves the name to a spare first; leases end only when there is none.
- **Maintenance** runs in the relay process (`src/maintenance.ts`): every minute it replaces and names; every `NAME_CHECK_MINUTES` (default 30) it health-checks named and spare proxies. **Admin → Proxy names → Run now** does one pass.
- The IP is hidden from the API and the client, but anyone can still see it through the proxy with a "what is my IP" site. That is accepted.

## 4. The relay

- Built: `src/relay.ts` (`LeaseRelay`), run by `npm run relay` (`src/relayMain.ts`) or inside `npm run dev` when `RELAY_LISTEN` is set. It speaks **SOCKS5 with username/password auth** (RFC 1929) and nothing else.
  - username = the proxy's name (`NY-2`) or the lease id (`ls_…`, older clients), password = lease secret (random, stored hashed; compared in constant time). Several profiles of one user on `NY-2` each have their own secret.
  - The relay closes a lease's connections when the upstream behind it changes, and records when each proxy last carried traffic.
- On connect: the lease is read from Postgres (cached 10 s). It must be active, and its proxy, source and user enabled.
- Revocation: every 5 s the relay re-checks the leases that have open connections and closes those that ended or whose proxy, source or user was turned off. (Polling instead of `LISTEN/NOTIFY`, so it also works through Supabase's transaction pooler.)
- Upstream dialing: an HTTP `CONNECT` to a Webshare or manual HTTP proxy, or SOCKS5 to a SOCKS upstream (shared with the proxy check, `openTunnel`).
- Per-lease limit: at most 256 open connections. Not built yet: byte metering (phase 4), bandwidth caps, destination port blocks.
- **UDP:** TCP only (`CONNECT`). DNS works through `socks5h` / remote resolution. Chrome falls back from QUIC to TCP. `UDP ASSOCIATE` can come later if needed.
- **Relay pinning:** a lease uses the same relay port and upstream, so the exit IP stays fixed for the profile, until the server replaces the upstream behind a name (only while the user is idle, or when the admin forces it).

Exposure: one public port, such as `:1080`. Rate-limit failed authentication by source IP.

---

## 5. AI gateway changes

What we keep from the current router: key selection, project cooldowns, breaker, model fallback, streaming.

What changes:
- Authentication accepts device tokens. Usage rows get `user_id, device_id` in place of `client_id`.
- Per-user limits: requests or tokens per day, and an optional balance check before the call.
- anti_bot_browser already supports a gateway `base_url` (`backend/services/ai/request.py`). Each device sets `base_url = https://central…` and `api_key = dv-…`, and stops holding Gemini keys.

> Google sets Gemini quota per Cloud project. Use paid-tier keys for resale and pay-as-you-go. Don't combine free-tier projects.

---

## 6. Data model (new and changed tables)

```sql
gkr_users        (id, name, email, status, balance_micros, limits jsonb, created_at)
gkr_devices      (id, user_id → users, pc_id, name, token_hash, token_last4,
                  last_seen_at, last_ip, status, created_at)
gkr_enrollments  (code_hash, user_id, expires_at, used_at)

gkr_proxies      (existing + source_id, protocol, country_code, city, exit_ip,
                  health, latency_ms, last_checked_at, state: available|cooling|retired,
                  cooling_until)
gkr_proxy_sources(id, kind: webshare|manual, label, key_enc, key_last4, enabled,
                  last_sync_at)                 -- replaces gkr_webshare_accounts
gkr_leases       (id 'ls_…', proxy_id, user_id, device_id, profile_id,
                  secret_hash, state: active|released|revoked,
                  started_at, ended_at, end_reason)
                  unique (proxy_id) where state = 'active'
gkr_lease_events (lease_id, at, kind: leased|moved|released|revoked|swapped, detail jsonb)

gkr_usage_proxy  (day, lease_id, user_id, bytes_up, bytes_down, connections)
gkr_usage        (existing; client_id → user_id + device_id)
gkr_ledger       (id, user_id, at, kind: proxy_time|proxy_bytes|ai_tokens|topup|adjust,
                  quantity, unit_price_micros, amount_micros, ref)
```

**(default)** Billing: the ledger records every unit (lease hours, GB, AI tokens). Prices live in a `gkr_prices` table and can be changed later. Nothing is charged until prices are set.

---

## 7. API

Device API (`Authorization: Bearer dv-…`):

| Method | Path | |
|---|---|---|
| POST | `/api/devices/enroll` | `{code, pc_id, name}` → device token (no auth) |
| GET  | `/api/me` | user, device, limits, balance |
| GET  | `/api/proxies/leases` | this user's active leases |
| GET  | `/api/proxies/cities` | cities with names, and how many this user could take now |
| GET  | `/api/proxies/names?city=` | names this user could take now, and the ones they hold (never the IP) |
| POST | `/api/proxies/leases` | `{profile_id}` with `city` (auto mode), `name`, or `country` (unnamed, older clients) → lease with `name`, `city`, `down` and the relay login (username = name) |
| POST | `/api/proxies/leases/:id/move` | `{profile_id, device_id?}` |
| POST | `/api/proxies/leases/:id/swap` | release and lease a replacement |
| DELETE | `/api/proxies/leases/:id` | release |
| GET  | `/api/usage` | this user's usage and ledger |
| *    | `/v1beta/*`, `/openai/v1/*` | Gemini gateway (same as today) |

Admin API (`ADMIN_TOKEN`): users, enrollment codes, devices (revoke), proxy sources (sync), proxies, leases (who holds what, revoke), usage and ledger, prices. Admin UI pages: **Users**, **Devices**, **Proxies** (with a holder column: user / device / profile), **Leases**, **Usage**.

---

## 8. Changes in anti_bot_browser

Built:
- **Settings → Central server**: server address and an enrollment code. The backend (`backend/services/central_server.py`) saves the device token in `data/central_server.json` (owner-only) and never shows it, except to "Use the server for Gemini", which sets the AI gateway address and makes the device token the only key.
- **Proxy source provider `central`** (SOCKS5 only, no pasting). **Get proxies** leases N proxies (optionally one country); each lease becomes one pool entry: relay host and port, username = lease id, password = lease secret. The app's own pool logic then gives entries to accounts (with its Accounts per proxy), so containers and phones are unchanged.
- Leases are pool slots, not accounts: the server's `profile_id` is a generated `slot-…`. The server's admin sees which user and PC holds each proxy; the app shows which account uses each entry.
- **Sync** marks entries whose lease the server ended (`lease_ended`: Poor proxy, no new account may take it) and adds back active leases of this PC that are missing locally. **Deleting** an entry gives its lease back.
- Entries share the relay's host and port, so the app matches them on host, port and username.

---

## 9. Build phases

1. **Identity**: users, devices, enrollment. Device tokens accepted by the Gemini gateway. Usage per user and device.
2. **Leasing**: lease tables, exclusive-lease API, cooling, admin views. No relay yet; the server can hand out upstream logins for testing.
3. **Relay** (built): SOCKS5 server, lease auth, revocation by polling. Not yet: byte metering, Docker Compose.
4. **Ledger and billing** (skipped for now): prices, ledger entries, per-user limits and balance checks.
5. **Client** (built): central mode in anti_bot_browser.
6. **Named proxies** (built, server side): global names per city, replacement behind the name, admin page. Not yet: the anti_bot_browser change (pick a city or a name, log in with the name, show `down`).

## Open questions
- Billing unit and prices (the ledger supports all three; we just pick).
- One proxy per profile (default) or several profiles per proxy for the same user?
- Supabase or Postgres on the VPS?
- Cooling period length (default 24h).
