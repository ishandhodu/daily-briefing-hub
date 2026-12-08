const URL = 'https://openrouter.ai/api/v1/responses';
const MODEL = 'deepseek/deepseek-v4.1-flash-1017';
const GROUPS = ['morning', 'afternoon', 'evening', 'anytime'];

export async function askModel({ instructions, input }, apiKey, fetchImpl = fetch, timeoutMs = 20000) {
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

const rawEntry = (i) => ({
  start: startMs(i),
  entry: { title: i.title, group: i.group, time: i.time || null, sources: [i.source], flag: null, overdue: !!i.overdue },
});

const emailLine = (m) => ({ from: m.from, subject: m.subject, time: m.time || null });

// Only the summary text comes from the model; who and what come from the real emails.
function emailPart(raw, emails) {
  if (!emails.length) return null;
  const obj = raw && typeof raw === 'object' ? raw : {};
  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  const byId = new Map(emails.map((m) => [m.id, m]));
  const ids = [...new Set(Array.isArray(obj.replyIds) ? obj.replyIds : [])];
  const needsReply = ids.map((id) => byId.get(id)).filter(Boolean).map(emailLine);
  return { summary, needsReply, all: rawEmails(emails) };
}

export function rawEmails(emails) {
  return emails.map(emailLine);
}

export function parseModelReply(text, items, emails = []) {
  const obj = extractJson(text);
  const byId = new Map(items.map((i) => [i.id, i]));
  const note = typeof obj.note === 'string' ? obj.note : '';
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
        flag: typeof e.flag === 'string' && e.flag ? e.flag : null,
        overdue: refs.some((i) => i.overdue),
      },
    });
  }
  // Unless the question asked for part of the day, nothing may silently vanish.
  if (obj.filtered !== true) {
    for (const i of items) if (!used.has(i.id)) pairs.push(rawEntry(i));
  }
  return { offTopic: false, note, entries: sortEntries(pairs), email: emailPart(obj.email, emails) };
}

export function rawEntries(items) {
  return sortEntries(items.map(rawEntry));
}
