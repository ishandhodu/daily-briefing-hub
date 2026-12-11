// The last 24 hours of a person's Gmail inbox, through the Gmail API (read-only).
// Only the sender, subject, labels and Gmail's own short snippet are read, never full bodies.
import { formatTime } from '../today.js';
import { google, googleProblem } from '../google.js';
import { GMAIL_QUERY, MAX_EMAILS, SNIPPET_CHARS, accountOf } from './gmail.js';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const NAME = 'Gmail';
const DAY_MS = 24 * 60 * 60 * 1000;
const AT_ONCE = 10;
const TABS = { CATEGORY_UPDATES: 'updates', CATEGORY_FORUMS: 'forums', CATEGORY_SOCIAL: 'social', CATEGORY_PROMOTIONS: 'promotions' };
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const header = (msg, name) => (msg.payload?.headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';

// "Name <a@b.com>, c@d.com" -> [{ name, address }]
export function parseAddresses(value) {
  return String(value).split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((part) => {
    const m = part.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    if (m) return { name: m[1].trim(), address: m[2].trim().toLowerCase() };
    const bare = part.trim().toLowerCase();
    return bare.includes('@') ? { name: '', address: bare } : null;
  }).filter(Boolean);
}

export function cleanSnippet(s) {
  const text = String(s || '')
    .replace(/&(#\d+|[a-z]+);/gi, (m, k) => (k[0] === '#' ? String.fromCodePoint(Number(k.slice(1)) || 32) : ENTITIES[k.toLowerCase()] ?? m))
    .replace(/[​-‍͏﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS - 1).trimEnd()}…` : text;
}

export function messageToEmail(msg, bounds) {
  const at = new Date(Number(msg.internalDate));
  const from = parseAddresses(header(msg, 'From'))[0];
  const labels = msg.labelIds || [];
  return {
    id: '',
    source: NAME,
    from: from ? from.name || from.address : 'Unknown sender',
    fromAddress: from?.address || '',
    account: accountOf({ to: parseAddresses(header(msg, 'To')), cc: parseAddresses(header(msg, 'Cc')) }),
    subject: header(msg, 'Subject').trim() || '(no subject)',
    snippet: cleanSnippet(msg.snippet),
    received: at.toISOString(),
    time: at < bounds.start ? `Yesterday ${formatTime(at)}` : formatTime(at),
    unread: labels.includes('UNREAD'),
    category: labels.map((l) => TABS[l]).find(Boolean) || 'primary',
  };
}

export async function fetchGmailApi(env, refreshToken, bounds, now = new Date(), fetchImpl = fetch) {
  if (!refreshToken) return { name: NAME, configured: false, ok: true, items: [], emails: [], error: null };
  try {
    const access = await google.accessToken(env, refreshToken, fetchImpl);
    const get = async (url) => {
      const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${access}` } });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      return res.json();
    };
    const list = await get(`${API}/messages?${new URLSearchParams({ q: GMAIL_QUERY, maxResults: String(MAX_EMAILS) })}`);
    const ids = (list.messages || []).map((m) => m.id).slice(0, MAX_EMAILS);
    const meta = new URLSearchParams([['format', 'metadata'], ...['From', 'To', 'Cc', 'Subject'].map((h) => ['metadataHeaders', h]),
      ['fields', 'id,labelIds,snippet,internalDate,payload/headers']]);
    // A few at a time, to stay inside Gmail's per-person rate limit.
    const messages = [];
    for (let i = 0; i < ids.length; i += AT_ONCE) {
      const batch = await Promise.all(ids.slice(i, i + AT_ONCE).map((id) => get(`${API}/messages/${id}?${meta}`).catch(() => null)));
      messages.push(...batch.filter(Boolean));
    }
    const since = now.getTime() - DAY_MS;
    const emails = messages
      .filter((m) => Number(m.internalDate) >= since)
      .sort((a, b) => Number(b.internalDate) - Number(a.internalDate))
      .map((m) => messageToEmail(m, bounds));
    return { name: NAME, configured: true, ok: true, items: [], emails, error: null };
  } catch (err) {
    return { name: NAME, configured: true, ok: false, items: [], emails: [], error: googleProblem(err, err.status) };
  }
}
