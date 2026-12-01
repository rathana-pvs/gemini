import { Hono } from 'hono';
import type { LeaseStore } from './leases.js';

const validLeaseId = (id: string) => /^ls_[A-Za-z0-9]{8,40}$/.test(id);

/** Admin routes for proxy leases. Mounted under /admin/api/leases (admin token already checked). */
export function leaseAdmin(leases: LeaseStore) {
  const r = new Hono();

  r.get('/', async (c) => {
    const state = c.req.query('state');
    const userId = c.req.query('user_id');
    if (state !== undefined && state !== 'active' && state !== 'ended') return c.json({ error: 'state must be active or ended' }, 400);
    if (userId !== undefined && !(Number.isSafeInteger(Number(userId)) && Number(userId) > 0)) return c.json({ error: 'Invalid user ID' }, 400);
    return c.json(await leases.adminList({ state, userId: userId ? Number(userId) : undefined }));
  });

  r.get('/:id/events', async (c) => {
    const id = c.req.param('id') ?? '';
    if (!validLeaseId(id)) return c.json({ error: 'Invalid lease ID' }, 400);
    return c.json(await leases.events(id));
  });

  r.post('/:id/revoke', async (c) => {
    const id = c.req.param('id') ?? '';
    if (!validLeaseId(id)) return c.json({ error: 'Invalid lease ID' }, 400);
    const b = await c.req.json().catch(() => ({}));
    const note = typeof b?.note === 'string' ? b.note.trim().slice(0, 200) : undefined;
    return (await leases.revoke(id, note || undefined))
      ? c.json({ ok: true }) : c.json({ error: 'No active lease with this ID' }, 404);
  });

  return r;
}
