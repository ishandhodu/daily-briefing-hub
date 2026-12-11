const URL = 'https://openrouter.ai/api/v1/responses';
const MODEL = 'deepseek/deepseek-v4.1-flash-1017';
const GROUPS = ['morning', 'afternoon', 'evening', 'anytime'];

export async function askModel({ instructions, input }, apiKey, fetchImpl = fetch, timeoutMs = 40000) {
  const res = await fetchImpl(URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, input: `${instructions}\n\n${input}` }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Model HTTP ${res.status}`);
  const data = await res.json();
  if (typeof data.output_text === 'string' && data.output_text) return data.output_text;
  // Only the final message counts; reasoning items can contain stray braces.
  return (data.output || [])
    .filter((o) => !o.type || o.type === 'message')
    .flatMap((o) => o.content || [])
    .filter((c) => !c.type || c.type === 'output_text')
    .map((c) => c.text)
    .filter((t) => typeof t === 'string')
    .join('');
}

function extractJson(text) {
  const stripped = String(text).replace(/```(?:json)?/gi, '');
  const first = stripped.indexOf('{');
  const last = stripped.lastIndexOf('}');
  if (first === -1 || last <= first) throw new Error('Unreadable model reply');
  try {
    const obj = JSON.parse(stripped.slice(first, last + 1));
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error();
    return obj;
  } catch {
    throw new Error('Unreadable model reply');
  }
}

const startMs = (item) => (item.start ? Date.parse(item.start) : Infinity);

function sortEntries(pairs) {
  return pairs
    .sort((a, b) => GROUPS.indexOf(a.entry.group) - GROUPS.indexOf(b.entry.group) || a.start - b.start)
    .map((p) => p.entry);
}

// What the page sorts on: an event goes in the day's rhythm, a task or assignment in small wins.
const kindOf = (refs) => (refs.some((i) => i.kind === 'event') ? 'event'
  : refs.some((i) => i.kind === 'assignment') ? 'assignment' : 'task');

const rawEntry = (i) => ({
  start: startMs(i),
  entry: { title: i.title, group: i.group, time: i.time || null, sources: [i.source], flag: null, overdue: !!i.overdue, kind: kindOf([i]) },
});

const emailLine = (m) => ({ from: m.from, subject: m.subject, time: m.time || null, unread: !!m.unread, account: m.account === 'outlook' ? 'outlook' : 'gmail' });

// The four email cards, in page order. Spam starts folded so it never crowds out real mail.
// Unsorted only appears when the model could not sort the inbox.
export const EMAIL_SECTIONS = [
  ['action', 'Action items', false],
  ['job', 'Job alerts', false],
  ['finance', 'Finance', false],
  ['spam', 'Spam and irrelevant', true],
  ['unsorted', 'Unsorted', false],
];
const BUCKETS = new Set(['action', 'job', 'finance', 'spam']);
// Gmail's Promotions, Social and Forums tabs are never shown to the model: they go straight to spam.
const NOISE_TABS = new Set(['forums', 'social', 'promotions']);
export const forModel = (m) => !NOISE_TABS.has(m.category);
// Job boards are always job alerts, whichever Gmail tab they land in and whatever the model says.
const JOB_SENDERS = /\b(jobright|linkedin)\b/i;
export const isJobSender = (m) => JOB_SENDERS.test(`${m.from || ''} ${m.fromAddress || ''}`);

// JobRight and LinkedIn always go to Job alerts. Otherwise the model picks one of the four cards for each Primary or Updates email; anything that fits
// none of them is spam. An email the model skipped lands in Unsorted, so nothing disappears.
// An older replyIds list still counts as Action items. Every email lands in exactly one card.
export function emailSections(emails, raw = {}) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const reply = new Set(Array.isArray(obj.replyIds) ? obj.replyIds : []);
  const picked = obj.sections && typeof obj.sections === 'object' && !Array.isArray(obj.sections) ? obj.sections : {};
  const buckets = new Map(EMAIL_SECTIONS.map(([k]) => [k, []]));
  for (const m of emails) {
    const want = typeof picked[m.id] === 'string' ? picked[m.id].trim().toLowerCase() : '';
    let key = 'unsorted';
    if (isJobSender(m)) key = 'job';
    else if (!forModel(m)) key = 'spam';
    else if (BUCKETS.has(want)) key = want;
    else if (reply.has(m.id)) key = 'action';
    else if (want) key = 'spam'; // "other", "newsletter" and the like
    buckets.get(key).push(emailLine(m));
  }
  return EMAIL_SECTIONS
    .map(([key, title, folded]) => ({ key, title, folded, emails: buckets.get(key) }))
    .filter((s) => s.emails.length);
}

function emailPart(raw, emails) {
  if (!emails.length) return null;
  const obj = raw && typeof raw === 'object' ? raw : {};
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  return { summary, sections: emailSections(emails, obj) };
}

export function rawEmails(emails) {
  return emails.length ? { summary: '', sections: emailSections(emails) } : null;
}

const NOTE_MAX = 300;
const FLAG_MAX = 160;
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);

// wholeDay: the question is the standard one, so the reply must cover the whole day. Emails and
// calendar text reach the model too, and one could try to make it answer "off topic" or hide items;
// for the standard question both are ignored.
export function parseModelReply(text, items, emails = [], { wholeDay = false } = {}) {
  const obj = extractJson(text);
  if (wholeDay) { obj.offTopic = false; obj.filtered = false; }
  const byId = new Map(items.map((i) => [i.id, i]));
  const note = typeof obj.note === 'string' ? clip(obj.note.trim(), NOTE_MAX) : '';
  if (obj.offTopic === true) return { offTopic: true, note, entries: [], email: null };

  const pairs = [];
  const used = new Set();
  for (const e of Array.isArray(obj.entries) ? obj.entries : []) {
    const ids = Array.isArray(e && e.ids) ? e.ids : [];
    const refs = [...new Set(ids)].filter((id) => !used.has(id)).map((id) => byId.get(id)).filter(Boolean);
    if (!refs.length) continue;
    refs.forEach((i) => used.add(i.id));
    const first = refs.find((i) => i.time) || refs[0];
    const wanted = typeof e.title === 'string' ? e.title.trim().toLowerCase() : '';
    const match = refs.length > 1 && refs.find((i) => String(i.title).trim().toLowerCase() === wanted);
    pairs.push({
      start: Math.min(...refs.map(startMs)),
      entry: {
        title: (match || refs[0]).title,
        group: first.group,
        time: first.time || null,
        sources: [...new Set(refs.map((i) => i.source))],
        flag: typeof e.flag === 'string' && e.flag.trim() ? clip(e.flag.trim(), FLAG_MAX) : null,
        overdue: refs.some((i) => i.overdue),
        kind: kindOf(refs),
      },
    });
  }
  // Unless the question asked for part of the day, nothing may silently vanish.
  if (obj.filtered !== true) {
    for (const i of items) if (!used.has(i.id)) pairs.push(rawEntry(i));
  }
  let email = emailPart(obj.email, emails);
  // A narrow question that isn't about email (say, only meetings) shouldn't bring the whole inbox along.
  if (email && obj.filtered === true && !email.summary) email = null;
  return { offTopic: false, note, entries: sortEntries(pairs), email };
}

export function rawEntries(items) {
  return sortEntries(items.map(rawEntry));
}
