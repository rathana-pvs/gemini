import { isIP } from 'node:net';
import { parseProxyUrl } from './proxyPool.js';

const LIST_URL = 'https://proxy.webshare.io/api/v2/proxy/list/';

export async function listWebshareProxies(apiKey: string) {
  const entries: Array<{ url: URL; label: string; priority: number; countryCode: string | null }> = [];
  const signal = AbortSignal.timeout(25_000);

  for (let page = 1; page <= 40; page++) {
    const url = new URL(LIST_URL);
    url.search = new URLSearchParams({ mode: 'direct', valid: 'true', page: String(page), page_size: '100' }).toString();
    const response = await fetch(url, { headers: { authorization: `Token ${apiKey}` }, redirect: 'error', signal });
    if (!response.ok) throw new Error(`Webshare returned HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data?.results)) throw new Error('Webshare returned an invalid proxy list');
    for (const item of data.results) {
      if (!item || item.valid !== true || typeof item.proxy_address !== 'string' ||
          !Number.isInteger(item.port) || item.port < 1 || item.port > 65535 ||
          typeof item.username !== 'string' || typeof item.password !== 'string') continue;
      const version = isIP(item.proxy_address);
      if (!version) continue;
      const host = version === 6 ? `[${item.proxy_address}]` : item.proxy_address;
      const endpoint = parseProxyUrl(`http://${host}:${item.port}`);
      endpoint.username = encodeURIComponent(item.username);
      endpoint.password = encodeURIComponent(item.password);
      const countryCode = typeof item.country_code === 'string' && /^[A-Za-z]{2}$/.test(item.country_code)
        ? item.country_code.toUpperCase() : null;
      entries.push({ url: endpoint, label: `Webshare ${countryCode ?? ''}`.trim(), priority: 0, countryCode });
    }
    if (!data.next) return entries;
  }
  throw new Error('Webshare list is larger than the 4,000 proxy import limit');
}
