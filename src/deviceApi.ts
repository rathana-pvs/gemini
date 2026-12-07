import { Hono, type Context } from 'hono';
import type { ClientRegistry } from './clients.js';
import type { UserDirectory } from './users.js';
import { LeaseError, type LeaseStore } from './leases.js';
import type { Client } from './clients.js';
import { onlyOwnLeases, parseInventory } from './inventory.js';
import { CITY_CODE, NAME, type NamedProxies } from './names.js';

/** Best-effort caller address for the device list. Informational only, never used for authorization. */
export function callerIp(c: Context): string | null {
  const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  const ip = forwarded || c.req.header('x-real-ip')?.trim();
  return ip && ip.length <= 64 ? ip : null;
}

const bearer = (c: Context) => {
  const auth = c.req.header('authorization') ?? '';
  return auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
};

/** API for anti_bot_browser installs. Mounted under /api. */
export function deviceApi(users: UserDirectory, clients: ClientRegistry, leases: LeaseStore, names: NamedProxies) {
  const r = new Hono();

  r.post('/devices/enroll', async (c) => {
    const b = await c.req.json().catch(() => null);
    const ok = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max;
    if (!b || !ok(b.code, 200) || !ok(b.pc_id, 200) || !ok(b.name, 100)) {
      return c.json({ error: 'Send {code, pc_id, name}' }, 400);
    }
    try {
      const out = await users.enroll(b.code.trim(), b.pc_id.trim(), b.name.trim(), callerIp(c));
      return out ? c.json(out, 201) : c.json({ error: 'This enrollment code is invalid, used or expired' }, 403);
    } catch (error) {
      // Two codes enrolling the same PC at the same moment: one wins.
      if ((error as { code?: string }).code === '23505') return c.json({ error: 'This PC is already being enrolled. Try again.' }, 409);
      throw error;
    }
  });

  r.get('/me', async (c) => {
    const client = await clients.authenticate(bearer(c));
    if (!client?.deviceId) return c.json({ error: 'Missing or invalid device token' }, 401);
    users.touch(client.deviceId, callerIp(c));
    const me = await users.me(client.deviceId);
    return me ? c.json(me) : c.json({ error: 'Missing or invalid device token' }, 401);
  });

  // The PC reports its phones, account counts and which accounts use each lease (see inventory.ts).
  r.put('/me/inventory', async (c) => {
    const client = await clients.authenticate(bearer(c));
    if (!client?.deviceId) return c.json({ error: 'Missing or invalid device token' }, 401);
    users.touch(client.deviceId, callerIp(c));
    const inventory = parseInventory(await c.req.json().catch(() => null));
    if (typeof inventory === 'string') return c.json({ error: inventory }, 400);
    const named = [...new Set([...Object.keys(inventory.leases), ...inventory.account_list.map((a) => a.lease).filter((l): l is string => !!l)])];
    const own = new Set(client.userId ? await leases.heldBy(client.userId, named) : []);
    await users.saveInventory(client.deviceId, onlyOwnLeases(inventory, own));
    return c.json({ ok: true });
  });

  // ---- proxy leases (device token required) -------------------------------
  const profileOk = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(v);
  const countryOk = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && /^[A-Za-z]{2}$/.test(v));
  const leaseIdOk = (id: string) => /^ls_[A-Za-z0-9]{8,40}$/.test(id);
  type Device = Client & { userId: number; deviceId: number };

  const withDevice = (handler: (c: Context, device: Device) => Promise<Response>) => async (c: Context) => {
    const client = await clients.authenticate(bearer(c));
    if (!client?.deviceId || !client.userId) return c.json({ error: 'Missing or invalid device token' }, 401);
    users.touch(client.deviceId, callerIp(c));
    try {
      return await handler(c, client as Device);
    } catch (error) {
      if (error instanceof LeaseError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  };
  const body = async (c: Context) => {
    const b = await c.req.json().catch(() => null);
    return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
  };

  const upper = (v: unknown) => (typeof v === 'string' ? v.trim().toUpperCase() : v);

  // Named proxies: the cities with names and how many this user could take, and the names themselves.
  r.get('/proxies/cities', withDevice(async (c, d) => c.json(await names.cities(d.userId))));
  r.get('/proxies/names', withDevice(async (c, d) => {
    const cityCode = upper(c.req.query('city') ?? null) as string | null;
    if (cityCode !== null && !CITY_CODE.test(cityCode)) return c.json({ error: 'A city code is 2 to 5 letters, such as NY' }, 400);
    return c.json(await names.namesFor(d.userId, cityCode));
  }));

  r.get('/proxies/leases', withDevice(async (c, d) => c.json(await leases.listForUser(d.userId))));

  // {profile_id, city?} any free name of that city (auto mode); {profile_id, name?} that name; {profile_id, country?} unnamed (older clients).
  r.post('/proxies/leases', withDevice(async (c, d) => {
    const b = await body(c);
    const cityCode = upper(b?.city ?? null) as string | null;
    const name = upper(b?.name ?? null) as string | null;
    if (!b || !profileOk(b.profile_id) || !countryOk(b.country) || (cityCode !== null && !CITY_CODE.test(cityCode)) ||
        (name !== null && !NAME.test(name)) || [b.country, cityCode, name].filter((v) => v != null).length > 1) {
      return c.json({ error: 'Send {profile_id} with one of city (such as NY), name (such as NY-2) or country (two letters)' }, 400);
    }
    const out = await leases.lease({ userId: d.userId, deviceId: d.deviceId, profileId: b.profile_id, country: b.country ?? null, city: cityCode, name });
    return c.json(out.lease, out.created ? 201 : 200);
  }));

  r.get('/proxies/leases/:id', withDevice(async (c, d) => {
    const id = c.req.param('id') ?? '';
    if (!leaseIdOk(id)) return c.json({ error: 'Lease not found' }, 404);
    return c.json(await leases.getForUser(id, d.userId));
  }));

  r.post('/proxies/leases/:id/move', withDevice(async (c, d) => {
    const id = c.req.param('id') ?? '';
    const b = await body(c);
    const deviceId = b?.device_id ?? d.deviceId;
    if (!leaseIdOk(id)) return c.json({ error: 'Lease not found' }, 404);
    if (!b || !profileOk(b.profile_id) || !(Number.isSafeInteger(deviceId) && deviceId > 0)) {
      return c.json({ error: 'Send {profile_id, device_id?}' }, 400);
    }
    return c.json(await leases.move(id, d.userId, { deviceId, profileId: b.profile_id }));
  }));

  r.post('/proxies/leases/:id/swap', withDevice(async (c, d) => {
    const id = c.req.param('id') ?? '';
    const b = (await body(c)) ?? {};
    if (!leaseIdOk(id)) return c.json({ error: 'Lease not found' }, 404);
    if (!countryOk(b.country)) return c.json({ error: 'Send country as two letters' }, 400);
    return c.json(await leases.swap(id, d.userId, b.country), 201);
  }));

  r.delete('/proxies/leases/:id', withDevice(async (c, d) => {
    const id = c.req.param('id') ?? '';
    if (!leaseIdOk(id)) return c.json({ error: 'Lease not found' }, 404);
    await leases.release(id, d.userId);
    return c.json({ ok: true });
  }));

  return r;
}
