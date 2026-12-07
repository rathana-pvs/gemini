import { Hono } from 'hono';
import { DEFAULT_ENROLLMENT_HOURS, MAX_ENROLLMENT_HOURS, type UserDirectory } from './users.js';
import { pacificDay } from './time.js';
import type { LeaseStore } from './leases.js';

const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max;
const email = (v: unknown): v is string => typeof v === 'string' && v.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(v.trim());
const validMaxProxies = (v: unknown) => v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100_000);
const MAX_BILLING_RANGE_MS = 400 * 86_400_000;
const validRpm = (v: unknown) => v === null || (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 100_000);

const object = async (c: { req: { json(): Promise<any> } }) => {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
};

/** Admin routes for users, enrollment codes and devices. Mounted under /admin/api (admin token already checked). */
export function userAdmin(users: UserDirectory, leases: LeaseStore) {
  const r = new Hono();

  // ---- users --------------------------------------------------------------
  r.get('/users', async (c) => c.json(await users.listUsers(c.req.query('day') || pacificDay())));

  r.post('/users', async (c) => {
    const b = await object(c);
    if (!b || !text(b.name, 100)) return c.json({ error: 'Enter a name up to 100 characters' }, 400);
    if (b.email != null && b.email !== '' && !email(b.email)) return c.json({ error: 'Enter a valid email address' }, 400);
    if (b.max_proxies !== undefined && !validMaxProxies(b.max_proxies)) {
      return c.json({ error: 'Proxy limit must be a whole number from 0 to 100000, or empty for no limit' }, 400);
    }
    const id = await users.createUser(b.name.trim(), b.email ? b.email.trim() : null);
    if (b.max_proxies !== undefined) await users.updateUser(id, { maxProxies: b.max_proxies });
    return c.json({ id }, 201);
  });

  r.patch('/users/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const b = await object(c);
    if (!validId(id) || !b ||
        (b.name !== undefined && !text(b.name, 100)) ||
        (b.email !== undefined && b.email !== null && b.email !== '' && !email(b.email)) ||
        (b.enabled !== undefined && typeof b.enabled !== 'boolean')) {
      return c.json({ error: 'Invalid user settings' }, 400);
    }
    if (b.max_proxies !== undefined && !validMaxProxies(b.max_proxies)) {
      return c.json({ error: 'Proxy limit must be a whole number from 0 to 100000, or empty for no limit' }, 400);
    }
    const ok = await users.updateUser(id, {
      name: b.name?.trim(),
      email: b.email === undefined ? undefined : b.email ? b.email.trim() : null,
      enabled: b.enabled,
      maxProxies: b.max_proxies,
    });
    return ok ? c.json({ ok }) : c.json({ error: 'User not found' }, 404);
  });

  r.delete('/users/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!validId(id)) return c.json({ error: 'Invalid user ID' }, 400);
    // End leases first so their proxies cool down before anyone else can take them.
    await leases.endForUser(id);
    return (await users.removeUser(id)) ? c.json({ ok: true }) : c.json({ error: 'User not found' }, 404);
  });

  // Ends every active lease of the user; they stay enabled and can lease again (up to their limit).
  r.post('/users/:id/revoke-leases', async (c) => {
    const id = Number(c.req.param('id'));
    if (!validId(id)) return c.json({ error: 'Invalid user ID' }, 400);
    if (!(await users.getUser(id))) return c.json({ error: 'User not found' }, 404);
    const b = (await object(c)) ?? {};
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 200) : '';
    return c.json({ revoked: await leases.revokeForUser(id, note || undefined) });
  });

  // Proxy time per user in a period (epoch ms, `to` exclusive), for billing.
  r.get('/billing', async (c) => {
    const from = Number(c.req.query('from')), to = Number(c.req.query('to'));
    const userId = c.req.query('user_id');
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from || to - from > MAX_BILLING_RANGE_MS) {
      return c.json({ error: 'Give from and to as epoch milliseconds, at most 400 days apart' }, 400);
    }
    if (userId !== undefined && !validId(Number(userId))) return c.json({ error: 'Invalid user ID' }, 400);
    return c.json(await leases.proxyHours({ from, to, userId: userId ? Number(userId) : undefined }));
  });

  r.post('/users/:id/enrollments', async (c) => {
    const id = Number(c.req.param('id'));
    const b = (await object(c)) ?? {};
    const hours = b.hours ?? DEFAULT_ENROLLMENT_HOURS;
    if (!validId(id)) return c.json({ error: 'Invalid user ID' }, 400);
    if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0 || hours > MAX_ENROLLMENT_HOURS) {
      return c.json({ error: `Choose a lifetime between 1 hour and ${MAX_ENROLLMENT_HOURS / 24} days` }, 400);
    }
    const user = await users.getUser(id);
    if (!user) return c.json({ error: 'User not found' }, 404);
    if (!user.enabled) return c.json({ error: 'Enable this user before adding devices' }, 400);
    return c.json(await users.createEnrollment(id, hours), 201);
  });

  // ---- devices ------------------------------------------------------------
  r.get('/devices', async (c) => {
    const userId = c.req.query('user_id');
    if (userId !== undefined && !validId(Number(userId))) return c.json({ error: 'Invalid user ID' }, 400);
    return c.json(await users.listDevices(c.req.query('day') || pacificDay(), userId ? Number(userId) : undefined));
  });

  r.patch('/devices/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const b = await object(c);
    if (!validId(id) || !b ||
        (b.name !== undefined && !text(b.name, 100)) ||
        (b.enabled !== undefined && typeof b.enabled !== 'boolean') ||
        (b.rpm !== undefined && !validRpm(b.rpm))) {
      return c.json({ error: 'Invalid device settings' }, 400);
    }
    const ok = await users.updateDevice(id, { name: b.name?.trim(), enabled: b.enabled, rpm: b.rpm });
    return ok ? c.json({ ok }) : c.json({ error: 'Device not found' }, 404);
  });

  r.post('/devices/:id/clear-report', async (c) => {
    const id = Number(c.req.param('id'));
    if (!Number.isSafeInteger(id) || id <= 0) return c.json({ error: 'Invalid device ID' }, 400);
    return (await users.clearInventory(id)) ? c.json({ ok: true }) : c.json({ error: 'Device not found' }, 404);
  });

  r.delete('/devices/:id', async (c) => {
    const id = Number(c.req.param('id'));
    if (!validId(id)) return c.json({ error: 'Invalid device ID' }, 400);
    return (await users.removeDevice(id)) ? c.json({ ok: true }) : c.json({ error: 'Device not found' }, 404);
  });

  return r;
}
