import { isIP } from 'node:net';
import { parseProxyUrl } from './proxyPool.js';
import type { Protocol } from './sources.js';

const LIST_URL = 'https://proxy.webshare.io/api/v2/proxy/list/';
/** Backbone proxies (rotating and residential plans) are all reached through this host. */
export const BACKBONE_HOST = 'p.webshare.io';
const MAX_PAGES = 40;

export type WebshareMode = 'direct' | 'backbone';
export interface WebshareEntry { url: URL; label: string; priority: number; countryCode: string | null }

async function listMode(apiKey: string, mode: WebshareMode, protocol: Protocol, signal: AbortSignal): Promise<WebshareEntry[]> {
  const entries: WebshareEntry[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = new URL(LIST_URL);
    url.search = new URLSearchParams({ mode, valid: 'true', page: String(page), page_size: '100' }).toString();
    const response = await fetch(url, { headers: { authorization: `Token ${apiKey}` }, redirect: 'error', signal });
    if (!response.ok) {
      const error = new Error(`Webshare returned HTTP ${response.status}`) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    const data = await response.json();
    if (!Array.isArray(data?.results)) throw new Error('Webshare returned an invalid proxy list');
    for (const item of data.results) {
      if (!item || item.valid !== true || !Number.isInteger(item.port) || item.port < 1 || item.port > 65535 ||
          typeof item.username !== 'string' || typeof item.password !== 'string') continue;
      let host: string;
      if (mode === 'direct') {
        const version = typeof item.proxy_address === 'string' ? isIP(item.proxy_address) : 0;
        if (!version) continue;
        host = version === 6 ? `[${item.proxy_address}]` : item.proxy_address;
      } else {
        // Backbone: always connect to p.webshare.io; the username picks the exit proxy.
        host = BACKBONE_HOST;
      }
      // Webshare proxies answer both HTTP and SOCKS5 on the same port; the source picks which one is used.
      const endpoint = parseProxyUrl(`${protocol}://${host}:${item.port}`);
      endpoint.username = encodeURIComponent(item.username);
      endpoint.password = encodeURIComponent(item.password);
      const countryCode = typeof item.country_code === 'string' && /^[A-Za-z]{2}$/.test(item.country_code)
        ? item.country_code.toUpperCase() : null;
      const label = ['Webshare', mode === 'backbone' ? 'backbone' : '', countryCode ?? ''].filter(Boolean).join(' ');
      entries.push({ url: endpoint, label, priority: 0, countryCode });
    }
    if (!data.next) return entries;
  }
  throw new Error('Webshare list is larger than the 4,000 proxy import limit');
}

/**
 * Valid proxies from the account's default plan. Proxy-list plans are listed in direct mode;
 * rotating and residential plans only in backbone mode, so an empty or refused direct list falls back to it.
 */
export async function listWebshareProxies(apiKey: string, protocol: Protocol = 'http'): Promise<{ entries: WebshareEntry[]; mode: WebshareMode }> {
  const signal = AbortSignal.timeout(25_000);
  try {
    const direct = await listMode(apiKey, 'direct', protocol, signal);
    if (direct.length) return { entries: direct, mode: 'direct' };
  } catch (error) {
    // 400: the plan requires backbone mode. Anything else (bad key, outage) is reported as is.
    if ((error as { status?: number }).status !== 400) throw error;
  }
  return { entries: await listMode(apiKey, 'backbone', protocol, signal), mode: 'backbone' };
}
