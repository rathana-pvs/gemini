import { Hono, type Context } from 'hono';
import { CITY_CODE, MAX_SPARES, NAME, NameError, type NamedProxies } from './names.js';

const body = async (c: Context) => {
  const b = await c.req.json().catch(() => null);
  return b && typeof b === 'object' && !Array.isArray(b) ? b : null;
};
const MAX_CITIES = 500;

/** Admin API for named proxies (mounted at /admin/api/names). */
export function nameAdmin(names: NamedProxies) {
  const r = new Hono();
  const guard = (handler: (c: Context) => Promise<Response>) => async (c: Context) => {
    try {
      return await handler(c);
    } catch (error) {
      if (error instanceof NameError) return c.json({ error: error.message }, error.status);
      throw error;
    }
  };
  const nameParam = (c: Context) => (c.req.param('name') ?? '').toUpperCase();

  r.get('/', async (c) => c.json(await names.adminList()));

  /** {sparesPerCity?, autoName?, cityCodes?: {"New York": "NY", ...}} */
  r.patch('/settings', async (c) => {
    const b = await body(c);
    if (!b) return c.json({ error: 'Send {sparesPerCity?, autoName?, cityCodes?}' }, 400);
    const patch: Record<string, unknown> = {};
    if (b.sparesPerCity !== undefined) {
      if (!Number.isInteger(b.sparesPerCity) || b.sparesPerCity < 0 || b.sparesPerCity > MAX_SPARES) {
        return c.json({ error: `Spares per city must be 0 to ${MAX_SPARES}` }, 400);
      }
      patch.sparesPerCity = b.sparesPerCity;
    }
    if (b.autoName !== undefined) {
      if (typeof b.autoName !== 'boolean') return c.json({ error: 'autoName is true or false' }, 400);
      patch.autoName = b.autoName;
    }
    if (b.cityCodes !== undefined) {
      const codes = b.cityCodes;
      if (!codes || typeof codes !== 'object' || Array.isArray(codes) || Object.keys(codes).length > MAX_CITIES) {
        return c.json({ error: 'Send cityCodes as {"City name": "CODE"}' }, 400);
      }
      const clean: Record<string, string> = {};
      for (const [cityName, code] of Object.entries(codes)) {
        const up = typeof code === 'string' ? code.trim().toUpperCase() : '';
        if (!cityName.trim() || cityName.length > 80 || !CITY_CODE.test(up)) {
          return c.json({ error: `"${cityName.slice(0, 80)}": a city code is 2 to 5 letters, such as NY` }, 400);
        }
        clean[cityName.trim()] = up;
      }
      patch.cityCodes = clean;
    }
    return c.json(await names.saveSettings(patch));
  });

  /** Give the next name of a city to a healthy unnamed proxy: {city, proxyId?}. */
  r.post('/', guard(async (c) => {
    const b = await body(c);
    const cityCode = typeof b?.city === 'string' ? b.city.trim().toUpperCase() : '';
    if (!CITY_CODE.test(cityCode)) return c.json({ error: 'Send {city, proxyId?}: a city code is 2 to 5 letters, such as NY' }, 400);
    if (b!.proxyId !== undefined && !(Number.isSafeInteger(b!.proxyId) && b!.proxyId > 0)) return c.json({ error: 'Invalid proxy ID' }, 400);
    return c.json(await names.create(cityCode, b!.proxyId), 201);
  }));

  /** Run one maintenance pass now (the relay process also runs one every minute). */
  r.post('/maintain', async (c) => c.json(await names.maintain()));

  /** New upstream behind a name: {force?}. Without force it waits until the holder is idle. */
  r.post('/:name/replace', guard(async (c) => {
    const name = nameParam(c);
    if (!NAME.test(name)) return c.json({ error: 'Name not found' }, 404);
    const b = (await body(c)) ?? {};
    const out = await names.replace(name, b.force === true);
    if (out.moved) return c.json(out);
    if (out.pending) return c.json({ ...out, message: out.reason === 'busy' ? `${name} is in use. It moves once its user has been idle.` : `No spare in ${name.split('-')[0]} yet. It moves when one is available.` }, 202);
    return c.json({ ...out, error: `No spare in ${name.split('-')[0]}. Add or check proxies of that city.` }, 409);
  }));

  r.delete('/:name', guard(async (c) => {
    const name = nameParam(c);
    if (!NAME.test(name)) return c.json({ error: 'Name not found' }, 404);
    await names.remove(name);
    return c.json({ ok: true });
  }));

  return r;
}
