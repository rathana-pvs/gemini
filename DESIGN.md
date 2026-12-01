# Central Server — Design (draft)

The central server for anti_bot_browser. It does three jobs:

1. **AI gateway**: rotates a pool of Gemini keys (today's router), with usage charged to a user and device.
2. **Proxy provider**: imports upstream proxies (Webshare or added by hand), leases each one to exactly one user, and **relays** all traffic through its own SOCKS5 server, so upstream logins never leave the server.
3. **Usage ledger**: records who used what (lease time, bytes, tokens), for pay-as-you-go billing.

Status: phases 1 (identity) and 2 (leasing) are built. Decisions made: relay through the server; proxies are for customers only, and the gateway calls Gemini directly (the old outbound proxy routing was removed). Open items are marked **(default)** and can be changed.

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

## 4. The relay

- A Node process (`src/relay/`) that speaks **SOCKS5 with username/password auth** (RFC 1929).
  - username = `lease id` (`ls_…`), password = lease secret (random, stored hashed).
- On connect: look up the lease in an in-memory cache. On a cache miss, read Postgres. Revocations arrive through `LISTEN/NOTIFY`, close live sockets within about a second, and fail closed.
- Upstream dialing: an HTTP `CONNECT` to a Webshare or manual HTTP proxy, or SOCKS5 to a SOCKS upstream.
- **Metering:** count bytes in and out per lease in memory and write them to `gkr_usage_proxy` every 30 s, and on disconnect.
- Per-lease limits (optional): max concurrent connections, bandwidth cap, and a block on destination ports such as 25 (SMTP), to protect upstream accounts.
- **UDP:** phase 1 supports TCP only (`CONNECT`). DNS works through `socks5h` / remote resolution. Chrome falls back from QUIC to TCP. `UDP ASSOCIATE` can come later if needed.
- **Relay pinning:** a lease always uses the same relay port and upstream, so the exit IP stays fixed for the profile.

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
| POST | `/api/proxies/leases` | `{profile_id, country?, prefer_previous?}` → `{lease_id, host, port, username, password, exit_ip, country}` |
| POST | `/api/proxies/leases/:id/move` | `{profile_id, device_id?}` |
| POST | `/api/proxies/leases/:id/swap` | release and lease a replacement |
| DELETE | `/api/proxies/leases/:id` | release |
| GET  | `/api/usage` | this user's usage and ledger |
| *    | `/v1beta/*`, `/openai/v1/*` | Gemini gateway (same as today) |

Admin API (`ADMIN_TOKEN`): users, enrollment codes, devices (revoke), proxy sources (sync), proxies, leases (who holds what, revoke), usage and ledger, prices. Admin UI pages: **Users**, **Devices**, **Proxies** (with a holder column: user / device / profile), **Leases**, **Usage**.

---

## 8. Changes in anti_bot_browser

- Settings: "Central server" URL and an enrollment code. It stores the device token.
- `proxy_service.py`: a new source kind `central`. "Assign proxy to profile" calls `POST /api/proxies/leases` and writes the returned relay host, port, user and pass into the existing proxy record. The containers stay the same.
- Release and replace actions call the matching lease endpoints. Local Webshare import is turned off when central mode is on.
- AI settings: `base_url` and the device token (already supported).

---

## 9. Build phases

1. **Identity**: users, devices, enrollment. Device tokens accepted by the Gemini gateway. Usage per user and device.
2. **Leasing**: lease tables, exclusive-lease API, cooling, admin views. No relay yet; the server can hand out upstream logins for testing.
3. **Relay**: SOCKS5 server, lease auth, LISTEN/NOTIFY revocation, byte metering, Docker Compose for the VPS.
4. **Ledger and billing**: prices, ledger entries, per-user limits and balance checks.
5. **Client**: central mode in anti_bot_browser.

## Open questions
- Billing unit and prices (the ledger supports all three; we just pick).
- One proxy per profile (default) or several profiles per proxy for the same user?
- Supabase or Postgres on the VPS?
- Cooling period length (default 24h).
