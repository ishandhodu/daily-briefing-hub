// Fetching a link someone pasted (a Canvas or calendar feed) without letting it reach private
// networks: every hop must be https on a public address, redirects are followed by hand and
// checked again, and the download is capped in time and size.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const FEED_MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export function isPrivateAddress(ip) {
  const v = String(ip).toLowerCase();
  if (isIP(v) === 4) {
    const [a, b] = v.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT
      || (a === 169 && b === 254) // link-local, cloud metadata
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19));
  }
  if (isIP(v) === 6) {
    if (v === '::' || v === '::1') return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('ff');
  }
  return true;
}

export function isPrivateHost(host) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(h)) return isPrivateAddress(h);
  return h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local') || !h.includes('.');
}

class Blocked extends Error {}

// Throws Blocked if the name, or any address it resolves to, is private.
async function checkHost(hostname, resolve) {
  if (isPrivateHost(hostname)) throw new Blocked('private host');
  if (!resolve) return;
  const addrs = await resolve(hostname);
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Blocked('private address');
}

async function readCapped(res, maxBytes) {
  if (!res.body?.getReader) {
    const text = await res.text();
    if (text.length > maxBytes) throw new Blocked('too large');
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel().catch(() => {}); throw new Blocked('too large'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// { ok: true, status, text } or { ok: false, status?, problem }. problem is 'blocked', 'too large'
// or 'network'. DNS is only checked with the real fetch; tests pass a fake fetch and fake hosts.
export async function fetchFeed(link, fetchImpl = fetch, { maxBytes = FEED_MAX_BYTES, timeoutMs = 8000, resolve } = {}) {
  const dns = resolve ?? (fetchImpl === globalThis.fetch ? (h) => lookup(h, { all: true }) : null);
  const signal = AbortSignal.timeout(timeoutMs);
  let url = String(link).trim().replace(/^webcal:\/\//i, 'https://');
  try {
    for (let hop = 0; ; hop++) {
      const u = new URL(url);
      if (u.protocol !== 'https:') throw new Blocked('not https');
      await checkHost(u.hostname, dns);
      const res = await fetchImpl(url, { redirect: 'manual', signal });
      const location = res.status >= 300 && res.status < 400 && res.headers?.get?.('location');
      if (location) {
        if (hop >= MAX_REDIRECTS) throw new Blocked('too many redirects');
        url = new URL(location, url).toString();
        continue;
      }
      if (!res.ok) return { ok: false, status: res.status, problem: 'http' };
      return { ok: true, status: res.status, text: await readCapped(res, maxBytes) };
    }
  } catch (err) {
    if (err instanceof Blocked) return { ok: false, problem: err.message === 'too large' ? 'too large' : 'blocked' };
    return { ok: false, problem: 'network' };
  }
}

// Plain words for a failed feed, for the Sources card and the Canvas paste box.
export function feedProblem(result, httpProblem) {
  if (result.problem === 'http') return httpProblem(result.status);
  if (result.problem === 'too large') return 'The calendar feed is too large to read';
  if (result.problem === 'blocked') return "That link can't be used. Copy the feed link from your calendar again";
  return 'Network error';
}
