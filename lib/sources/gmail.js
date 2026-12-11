import { ImapFlow } from 'imapflow';
import { formatTime } from '../today.js';

const NAME = 'Gmail';
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_EMAILS = 50;
export const SNIPPET_CHARS = 200;
// Every inbox tab (Primary, Promotions, Social, Updates); the briefing sorts them into sections.
export const GMAIL_QUERY = 'in:inbox newer_than:1d';
// Gmail's own tabs. Anything in none of them is Primary.
export const GMAIL_TABS = ['updates', 'forums', 'social', 'promotions'];

export function defaultClient(user, pass) {
  return new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: { user, pass: String(pass).replace(/\s+/g, '') },
    logger: false,
    socketTimeout: 15000,
  });
}

// The first readable text part: plain text wins over HTML; attachments are skipped.
export function textPart(node) {
  const found = { plain: null, html: null };
  (function walk(n) {
    if (!n) return;
    if (n.childNodes && n.childNodes.length) return n.childNodes.forEach(walk);
    if (n.disposition === 'attachment') return;
    const type = String(n.type || '').toLowerCase();
    const part = { part: n.part || '1', encoding: n.encoding, charset: n.parameters && n.parameters.charset };
    if (type === 'text/plain' && !found.plain) found.plain = { ...part, html: false };
    if (type === 'text/html' && !found.html) found.html = { ...part, html: true };
  })(node);
  return found.plain || found.html;
}

function decodeBytes(buf, encoding) {
  const enc = String(encoding || '').toLowerCase();
  const s = buf.toString('latin1');
  if (enc === 'base64') {
    const clean = s.replace(/[^A-Za-z0-9+/=]/g, '');
    return Buffer.from(clean.slice(0, clean.length - (clean.length % 4)), 'base64');
  }
  if (enc === 'quoted-printable') {
    const bytes = [];
    const t = s.replace(/=\r?\n/g, '');
    for (let i = 0; i < t.length; i++) {
      if (t[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) {
        bytes.push(parseInt(t.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(t.charCodeAt(i) & 0xff);
      }
    }
    return Buffer.from(bytes);
  }
  return buf;
}

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

export function snippetFrom(buf, { encoding, charset, html } = {}) {
  const bytes = decodeBytes(buf, encoding);
  let text;
  try {
    text = new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch {
    text = new TextDecoder('utf-8').decode(bytes);
  }
  if (html) {
    text = text
      .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&(#\d+|[a-z]+|#39);/gi, (m, k) => {
        if (k[0] === '#' && k !== '#39') return String.fromCodePoint(Number(k.slice(1)) || 32);
        return ENTITIES[k.toLowerCase()] ?? m;
      });
  }
  // Drop the quoted thread so the snippet is the new message.
  text = text.split(/\r?\nOn .{0,200}wrote:/)[0];
  text = text.replace(/[​-‍͏﻿]/g, '').replace(/\s+/g, ' ').trim();
  return text.length > SNIPPET_CHARS ? `${text.slice(0, SNIPPET_CHARS - 1).trimEnd()}…` : text;
}

// Mail sent to a school address (any .edu, or .ac.xx / .edu.xx abroad), usually forwarded from a
// school account, goes in the School inbox card. Stored as account 'outlook' so saved briefs still read.
export const SCHOOL_DOMAIN = /\.(edu|edu\.[a-z]{2}|ac\.[a-z]{2})$/;
const addresses = (list) => (Array.isArray(list) ? list : []).map((a) => String(a && a.address || '').toLowerCase()).filter(Boolean);
export function accountOf(envelope) {
  const to = [...addresses(envelope && envelope.to), ...addresses(envelope && envelope.cc)];
  return to.some((a) => SCHOOL_DOMAIN.test(a.split('@')[1] ?? '')) ? 'outlook' : 'gmail';
}

function sender(envelope) {
  const f = envelope && envelope.from && envelope.from[0];
  if (!f) return 'Unknown sender';
  return (f.name && f.name.trim()) || f.address || 'Unknown sender';
}

export async function fetchGmail(user, pass, bounds, now = new Date(), createClient = defaultClient) {
  if (!user || !pass) return { name: NAME, configured: false, ok: true, items: [], emails: [], error: null };
  let client;
  try {
    client = createClient(user, pass);
    // An 'error' event with no listener would crash the function.
    if (typeof client.on === 'function') client.on('error', () => {});
    await client.connect();
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    let messages = [];
    const bodies = new Map();
    const tabOf = new Map();
    try {
      const uids = (await client.search({ gmraw: GMAIL_QUERY }, { uid: true })) || [];
      const newest = [...uids].sort((a, b) => b - a).slice(0, MAX_EMAILS);
      for (const tab of GMAIL_TABS) {
        if (!newest.length) break;
        const inTab = (await client.search({ gmraw: `${GMAIL_QUERY} category:${tab}` }, { uid: true })) || [];
        for (const uid of inTab) if (!tabOf.has(uid)) tabOf.set(uid, tab);
      }
      if (newest.length) {
        messages = await client.fetchAll(newest.join(','), {
          uid: true, envelope: true, internalDate: true, flags: true, bodyStructure: true,
        }, { uid: true });
        // One fetch per distinct part id, so each message's text comes back in a single round trip.
        const byPart = new Map();
        for (const m of messages) {
          const p = textPart(m.bodyStructure);
          if (!p) continue;
          m.textInfo = p;
          if (!byPart.has(p.part)) byPart.set(p.part, []);
          byPart.get(p.part).push(m.uid);
        }
        for (const [part, list] of byPart) {
          const got = await client.fetchAll(list.join(','), {
            uid: true, bodyParts: [{ key: part, maxLength: 4000 }],
          }, { uid: true });
          for (const g of got) {
            const buf = g.bodyParts && [...g.bodyParts.values()][0];
            if (buf) bodies.set(g.uid, buf);
          }
        }
      }
    } finally {
      lock.release();
    }

    const since = now.getTime() - DAY_MS;
    const emails = messages
      .map((m) => ({ m, at: new Date(m.internalDate) }))
      .filter(({ at }) => !Number.isNaN(at.getTime()) && at.getTime() >= since)
      .sort((a, b) => b.at - a.at)
      .map(({ m, at }) => ({
        id: '',
        source: NAME,
        from: sender(m.envelope),
        fromAddress: addresses(m.envelope && m.envelope.from)[0] || '',
        account: accountOf(m.envelope),
        subject: (m.envelope && m.envelope.subject && m.envelope.subject.trim()) || '(no subject)',
        snippet: bodies.has(m.uid) ? snippetFrom(bodies.get(m.uid), m.textInfo) : '',
        received: at.toISOString(),
        time: at < bounds.start ? `Yesterday ${formatTime(at)}` : formatTime(at),
        unread: !(m.flags && m.flags.has('\\Seen')),
        category: tabOf.get(m.uid) || 'primary',
      }));
    return { name: NAME, configured: true, ok: true, items: [], emails, error: null };
  } catch (err) {
    const error = err && err.authenticationFailed ? 'Login failed' : 'Network error';
    return { name: NAME, configured: true, ok: false, items: [], emails: [], error };
  } finally {
    if (client) {
      try { await client.logout(); } catch { /* already closed */ }
    }
  }
}
