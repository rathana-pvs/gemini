/**
 * Postgres schema (Supabase). Idempotent: safe to run on every deploy / dev start.
 * Times are epoch milliseconds (bigint); "day" is the Pacific quota day as YYYY-MM-DD.
 */
export const SCHEMA = `
create table if not exists gkr_keys (
  id             bigserial primary key,
  label          text    not null default '',
  key_enc        text    not null,
  key_hash       text    not null unique,
  key_last4      text    not null,
  project        text,
  tier           text    not null default 'free',
  priority       integer not null default 0,
  limits         jsonb   not null default '{}'::jsonb,
  enabled        boolean not null default true,
  invalid_reason text,
  failures       integer not null default 0,
  breaker_until  bigint  not null default 0,
  last_used_at   bigint  not null default 0,
  last_error     text,
  last_error_at  bigint  not null default 0,
  created_at     bigint  not null
);

create table if not exists gkr_clients (
  id         bigserial primary key,
  name       text    not null,
  token_hash text    not null unique,
  token_enc  text,
  rpm        integer,
  enabled    boolean not null default true,
  created_at bigint  not null
);

-- Per (quota scope, model): cooldowns, daily exhaustion and daily request count.
-- scope = 'p:<project>' (keys in one Google project share quota) or 'k:<key id>'.
create table if not exists gkr_model_state (
  scope          text    not null,
  model          text    not null,
  cooldown_until bigint  not null default 0,
  exhausted_day  text,
  rpd_day        text,
  rpd            integer not null default 0,
  primary key (scope, model)
);

-- One row per upstream call; the last 60s give live RPM / TPM. Old rows are pruned.
create table if not exists gkr_events (
  id        bigserial primary key,
  scope     text    not null,
  model     text    not null,
  client_id bigint  not null,
  at        bigint  not null,
  tokens    integer not null default 0
);
create index if not exists gkr_events_scope_idx  on gkr_events (scope, model, at);
create index if not exists gkr_events_client_idx on gkr_events (client_id, at);
create index if not exists gkr_events_at_idx     on gkr_events (at);

create table if not exists gkr_usage (
  day       text    not null,
  key_id    bigint  not null,
  client_id bigint  not null,
  model     text    not null,
  requests  integer not null default 0,
  tokens    bigint  not null default 0,
  errors    integer not null default 0,
  primary key (day, key_id, client_id, model)
);

-- Supabase exposes the public schema over its REST API. Row level security with no
-- policies blocks that path; the gateway connects as the table owner and is unaffected.
alter table gkr_keys        enable row level security;
alter table gkr_clients     enable row level security;
alter table gkr_model_state enable row level security;
alter table gkr_events      enable row level security;
alter table gkr_usage       enable row level security;
create table if not exists gkr_proxies (
  id             bigserial primary key,
  label          text    not null default '',
  origin         text    not null,
  url_enc        text    not null,
  url_hash       text    not null unique,
  enabled        boolean not null default true,
  priority       integer not null default 0,
  cooldown_until bigint  not null default 0,
  last_used_at   bigint  not null default 0
);

alter table gkr_proxies enable row level security;

create table if not exists gkr_webshare_accounts (
  id        bigserial primary key,
  label     text not null default '',
  key_enc   text not null,
  key_hash  text not null unique,
  key_last4 text not null,
  enabled   boolean not null default true
);
alter table gkr_webshare_accounts enable row level security;

create table if not exists gkr_settings (
  name  text primary key,
  value jsonb not null
);
alter table gkr_settings enable row level security;

-- Customers. Proxies and billing belong to a user; a user owns one or more devices.
create table if not exists gkr_users (
  id         bigserial primary key,
  name       text    not null,
  email      text,
  enabled    boolean not null default true,
  created_at bigint  not null
);
alter table gkr_users enable row level security;
-- Most proxies a user may hold at once (pay as you go). Null means no limit.
alter table gkr_users add column if not exists max_proxies integer;

-- One anti_bot_browser install (a PC). Its gateway token is the linked gkr_clients row,
-- so rate limits and usage keep working per client_id.
create table if not exists gkr_devices (
  id           bigserial primary key,
  user_id      bigint not null references gkr_users (id) on delete cascade,
  client_id    bigint not null unique references gkr_clients (id) on delete cascade,
  pc_id        text   not null,
  last_seen_at bigint not null default 0,
  last_ip      text,
  created_at   bigint not null,
  unique (user_id, pc_id)
);
alter table gkr_devices enable row level security;
-- The PC's latest report of its phones and accounts (see inventory.ts), and when it came.
alter table gkr_devices add column if not exists inventory    jsonb;
alter table gkr_devices add column if not exists inventory_at bigint not null default 0;

-- One-time codes an admin gives a user to register a device.
create table if not exists gkr_enrollments (
  code_hash  text   primary key,
  user_id    bigint not null references gkr_users (id) on delete cascade,
  expires_at bigint not null,
  used_at    bigint,
  device_id  bigint,
  created_at bigint not null
);
alter table gkr_enrollments enable row level security;
-- Proxy leasing. A proxy is held by at most one user at a time (gkr_proxies.holder_user_id).
alter table gkr_proxies add column if not exists country_code        text;
-- After a release the proxy rests until this time before another user can lease it.
alter table gkr_proxies add column if not exists lease_cooling_until bigint not null default 0;
alter table gkr_proxies add column if not exists last_user_id        bigint;

create table if not exists gkr_leases (
  id          text   primary key,
  proxy_id    bigint references gkr_proxies (id) on delete set null,
  user_id     bigint not null references gkr_users (id) on delete cascade,
  device_id   bigint references gkr_devices (id) on delete set null,
  profile_id  text,
  secret_hash text   not null,
  secret_enc  text   not null,
  state       text   not null default 'active',
  started_at  bigint not null,
  ended_at    bigint,
  end_reason  text
);
-- One proxy per profile: a device's profile holds at most one active lease.
create unique index if not exists gkr_leases_profile_active on gkr_leases (device_id, profile_id) where state = 'active';
create index if not exists gkr_leases_user_idx on gkr_leases (user_id, state);
alter table gkr_leases enable row level security;

create table if not exists gkr_lease_events (
  id       bigserial primary key,
  lease_id text   not null references gkr_leases (id) on delete cascade,
  at       bigint not null,
  kind     text   not null,
  detail   jsonb  not null default '{}'::jsonb
);
create index if not exists gkr_lease_events_lease_idx on gkr_lease_events (lease_id, at);
alter table gkr_lease_events enable row level security;
-- Proxy sources: one provider account or one batch of proxies. Every proxy belongs to one source.
create table if not exists gkr_proxy_sources (
  id                 bigserial primary key,
  name               text    not null,
  provider           text    not null default 'manual',   -- manual | webshare
  protocol           text    not null default 'http',     -- http | socks5, for pasted proxies
  -- How many profiles of the one holding user may share a proxy; null follows the global setting.
  accounts_per_proxy integer,
  key_enc            text,
  key_hash           text unique,
  key_last4          text,
  enabled            boolean not null default true,
  last_sync_at       bigint  not null default 0,
  created_at         bigint  not null default 0
);
alter table gkr_proxy_sources enable row level security;

-- Earlier Webshare accounts become Webshare sources.
insert into gkr_proxy_sources (name, provider, protocol, key_enc, key_hash, key_last4, enabled, created_at)
  select coalesce(nullif(label, ''), 'Webshare'), 'webshare', 'http', key_enc, key_hash, key_last4, enabled, 0
  from gkr_webshare_accounts on conflict (key_hash) do nothing;

alter table gkr_proxies add column if not exists source_id bigint;
alter table gkr_proxies drop constraint if exists gkr_proxies_source_id_fkey;
alter table gkr_proxies add constraint gkr_proxies_source_id_fkey foreign key (source_id) references gkr_proxy_sources (id) on delete cascade;
-- The one user whose profiles hold this proxy, and how many of their profiles do.
alter table gkr_proxies add column if not exists holder_user_id bigint;
alter table gkr_proxies add column if not exists holder_count   integer not null default 0;
-- Last health check: reachability, latency, speed, exit IP and location.
alter table gkr_proxies add column if not exists health         jsonb;
alter table gkr_proxies add column if not exists checked_at     bigint not null default 0;
-- Set when the provider no longer lists this proxy.
alter table gkr_proxies add column if not exists missing_since  bigint;

-- Proxies saved before sources existed go into a "Manual" source.
insert into gkr_proxy_sources (name, provider, protocol, created_at)
  select 'Manual', 'manual', 'http', 0
  where exists (select 1 from gkr_proxies where source_id is null)
    and not exists (select 1 from gkr_proxy_sources where provider = 'manual' and name = 'Manual');
update gkr_proxies set source_id = (select min(id) from gkr_proxy_sources where provider = 'manual' and name = 'Manual')
  where source_id is null;

-- Several profiles of one user may now share a proxy; holder_user_id keeps it to one user.
drop index if exists gkr_leases_proxy_active;
update gkr_proxies p set holder_user_id = x.user_id, holder_count = x.n
  from (select proxy_id, min(user_id) as user_id, count(*) as n from gkr_leases where state = 'active' group by proxy_id) x
  where x.proxy_id = p.id and p.holder_count = 0;
-- Named proxies: a permanent global name such as NY-2 lives on the upstream proxy currently behind it.
-- Replacing the upstream moves the name (and its holder and active leases) to another proxy of the same city.
alter table gkr_proxies add column if not exists name            text;
alter table gkr_proxies add column if not exists name_city       text;
alter table gkr_proxies add column if not exists name_created_at bigint;
-- City code set by the admin; null takes it from the last check's city through the city table (setting city_codes).
alter table gkr_proxies add column if not exists city_code       text;
-- False keeps this proxy a spare: automatic naming skips it (set when the admin deletes its name).
alter table gkr_proxies add column if not exists auto_name       boolean not null default true;
-- Last time the relay carried traffic through it; replacement waits until the holder has been idle.
alter table gkr_proxies add column if not exists traffic_at      bigint not null default 0;
-- Admin asked for a new upstream behind this name; done once the holder is idle.
alter table gkr_proxies add column if not exists replace_requested_at bigint;
-- Deferred so one statement can move a name from one proxy to another.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'gkr_proxies_name_key') then
    alter table gkr_proxies add constraint gkr_proxies_name_key unique (name) deferrable initially deferred;
  end if;
end $$;
-- The last number given per city. Numbers only go up, so a name is never reused.
create table if not exists gkr_name_seq (
  city text    primary key,
  last integer not null
);
alter table gkr_name_seq enable row level security;
-- Values the postgres.js driver once saved as JSON strings ("{...}") become real JSON again.
update gkr_keys         set limits = (limits #>> '{}')::jsonb where jsonb_typeof(limits) = 'string';
update gkr_settings     set value  = (value  #>> '{}')::jsonb where jsonb_typeof(value)  = 'string';
update gkr_proxies      set health = (health #>> '{}')::jsonb where jsonb_typeof(health) = 'string';
update gkr_lease_events set detail = (detail #>> '{}')::jsonb where jsonb_typeof(detail) = 'string';
`;
