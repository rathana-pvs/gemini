/**
 * What a client PC reports about itself: its phones, how many accounts it runs, and which of them use
 * each leased proxy. The server can't see phones on its own (they plug into the PC), so the PC sends
 * this report and the admin pages show the latest one. Phone and account ids are hashes made on the PC,
 * never serials or the PC's own profile ids. Leases the device's user doesn't hold are dropped on save.
 */
export const PHONE_STATUSES = ['online', 'offline', 'unauthorized', 'disconnected'] as const;
/** Account health stages, as anti_bot_browser works them out from each account's history. */
export const ACCOUNT_STAGES = ['new', 'warming_up', 'ready', 'resting', 'attention', 'on_hold'] as const;

export interface InventoryPhone {
  id: string;
  label: string;
  model: string | null;
  android: string | null;
  accounts: number;
  last_seen: number | null;
  /** Whether the PC can reach it over ADB right now; null from clients that don't say. */
  status: (typeof PHONE_STATUSES)[number] | null;
  /** A job (posting, warming…) is running on it. */
  busy: boolean;
}

export interface InventoryAccount {
  id: string;
  name: string;
  /** The phone it runs on, or null for a browser account. */
  phone: string | null;
  stage: (typeof ACCOUNT_STAGES)[number] | null;
  reason: string | null;
  lease: string | null;
}

export interface LeaseUse {
  /** Browser accounts on this PC using the lease. */
  browser: number;
  /** Phones using it, by phone id, with the number of accounts on each. */
  phones: Record<string, number>;
}

export interface Inventory {
  phones: InventoryPhone[];
  accounts: { browser: number; phone: number };
  account_list: InventoryAccount[];
  leases: Record<string, LeaseUse>;
}

const MAX_PHONES = 200;
const MAX_LEASES = 5000;
const MAX_ACCOUNTS = 5000;
const ACCOUNT_ID = /^ac_[A-Za-z0-9]{8,40}$/;
const MAX_COUNT = 100_000;
const PHONE_ID = /^[A-Za-z0-9_-]{4,64}$/;
const LEASE_ID = /^ls_[A-Za-z0-9]{8,40}$/;

const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_COUNT ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** Checks a report and keeps only known fields. Returns an error message instead when it is malformed. */
export function parseInventory(body: unknown): Inventory | string {
  const b = obj(body);
  if (!b) return 'Send {phones, accounts, leases}';
  if (!Array.isArray(b.phones) || b.phones.length > MAX_PHONES) return `phones must be a list of at most ${MAX_PHONES}`;
  const phones: InventoryPhone[] = [];
  const seen = new Set<string>();
  for (const raw of b.phones) {
    const p = obj(raw);
    const id = p && typeof p.id === 'string' && PHONE_ID.test(p.id) ? p.id : null;
    if (!p || !id || seen.has(id)) return 'Each phone needs a unique id of 4 to 64 letters, digits, - or _';
    seen.add(id);
    const lastSeen = p.last_seen;
    phones.push({
      id,
      label: text(p.label, 100) ?? 'Phone',
      model: text(p.model, 100),
      android: text(p.android, 20),
      accounts: count(p.accounts) ?? 0,
      last_seen: typeof lastSeen === 'number' && Number.isSafeInteger(lastSeen) && lastSeen > 0 ? lastSeen : null,
      status: (PHONE_STATUSES as readonly unknown[]).includes(p.status) ? p.status as InventoryPhone['status'] : null,
      busy: p.busy === true,
    });
  }
  const a = obj(b.accounts);
  if (!a || count(a.browser) == null || count(a.phone) == null) return 'accounts must be {browser, phone} counts';
  const l = obj(b.leases);
  if (!l || Object.keys(l).length > MAX_LEASES) return `leases must be an object of at most ${MAX_LEASES} leases`;
  const leases: Record<string, LeaseUse> = {};
  for (const [leaseId, raw] of Object.entries(l)) {
    const u = obj(raw);
    if (!LEASE_ID.test(leaseId) || !u || count(u.browser) == null) return 'Each lease needs {browser, phones}';
    const ph = obj(u.phones ?? {});
    if (!ph) return 'Each lease needs {browser, phones}';
    const onPhones: Record<string, number> = {};
    for (const [phoneId, n] of Object.entries(ph)) {
      if (!seen.has(phoneId) || count(n) == null) return 'A lease names a phone that is not in phones';
      onPhones[phoneId] = n as number;
    }
    leases[leaseId] = { browser: u.browser as number, phones: onPhones };
  }
  // Optional: older clients send only the counts.
  const list = b.account_list ?? [];
  if (!Array.isArray(list) || list.length > MAX_ACCOUNTS) return `account_list must be a list of at most ${MAX_ACCOUNTS}`;
  const accountList: InventoryAccount[] = [];
  const ids = new Set<string>();
  for (const raw of list) {
    const x = obj(raw);
    if (!x || typeof x.id !== 'string' || !ACCOUNT_ID.test(x.id) || ids.has(x.id)) return 'Each account needs a unique id (ac_…)';
    ids.add(x.id);
    const phone = x.phone == null ? null : typeof x.phone === 'string' && seen.has(x.phone) ? x.phone : undefined;
    const lease = x.lease == null ? null : typeof x.lease === 'string' && LEASE_ID.test(x.lease) ? x.lease : undefined;
    if (phone === undefined) return 'An account names a phone that is not in phones';
    if (lease === undefined) return 'An account has an invalid lease id';
    accountList.push({
      id: x.id, name: text(x.name, 100) ?? 'Account', phone,
      stage: (ACCOUNT_STAGES as readonly unknown[]).includes(x.stage) ? x.stage as InventoryAccount['stage'] : null,
      reason: text(x.reason, 200), lease,
    });
  }
  return { phones, accounts: { browser: a.browser as number, phone: a.phone as number }, account_list: accountList, leases };
}

/** Keeps only leases the user holds, so a PC can't show someone else's lease as its own. */
export function onlyOwnLeases(inv: Inventory, own: Set<string>): Inventory {
  return {
    ...inv,
    leases: Object.fromEntries(Object.entries(inv.leases).filter(([id]) => own.has(id))),
    account_list: inv.account_list.map((a) => (a.lease && !own.has(a.lease) ? { ...a, lease: null } : a)),
  };
}

/** A PC reports every 5 minutes; a report older than this is shown as out of date. */
export const REPORT_STALE_MS = 15 * 60_000;

/**
 * The report as it stands now: accounts on leases that have since ended are dropped (with the phone and total
 * counts they made up), leases that ended disappear, and each active lease gets its proxy's name for display.
 */
export function currentInventory(inv: Inventory, active: Map<string, string | null>):
  Inventory & { lease_names: Record<string, string | null> } {
  const gone = inv.account_list.filter((a) => a.lease && !active.has(a.lease));
  const perPhone = new Map<string, number>();
  for (const a of gone) if (a.phone) perPhone.set(a.phone, (perPhone.get(a.phone) ?? 0) + 1);
  const goneOnPhones = gone.filter((a) => a.phone).length;
  const leases = Object.fromEntries(Object.entries(inv.leases).filter(([id]) => active.has(id)));
  const named = new Set([...Object.keys(leases), ...inv.account_list.map((a) => a.lease).filter((l): l is string => !!l && active.has(l))]);
  return {
    phones: inv.phones
      .map((p) => ({ ...p, accounts: Math.max(0, p.accounts - (perPhone.get(p.id) ?? 0)) }))
      .filter((p) => p.accounts > 0 || !perPhone.has(p.id)),
    accounts: {
      browser: Math.max(0, inv.accounts.browser - (gone.length - goneOnPhones)),
      phone: Math.max(0, inv.accounts.phone - goneOnPhones),
    },
    account_list: inv.account_list.filter((a) => !gone.includes(a)),
    leases,
    lease_names: Object.fromEntries([...named].map((id) => [id, active.get(id) ?? null])),
  };
}
