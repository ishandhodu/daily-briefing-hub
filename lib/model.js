const URL = 'https://openrouter.ai/api/v1/responses';
const MODEL = 'deepseek/deepseek-v4.1-flash-1017';
const GROUPS = ['morning', 'afternoon', 'evening', 'anytime'];

export async function askModel({ instructions, input }, apiKey, fetchImpl = fetch) {
  const res = await fetchImpl(URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      input: [
        { role: 'system', content: instructions },
        { role: 'user', content: input },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Model HTTP ${res.status}`);
  const data = await res.json();
  if (typeof data.output_text === 'string' && data.output_text) return data.output_text;
  return (data.output || [])
    .flatMap((o) => o.content || [])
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

export function parseModelReply(text, items) {
  const obj = extractJson(text);
  const byId = new Map(items.map((i) => [i.id, i]));
  const note = typeof obj.note === 'string' ? obj.note : '';
  if (obj.offTopic === true) return { offTopic: true, note, entries: [] };

  const pairs = [];
  for (const e of Array.isArray(obj.entries) ? obj.entries : []) {
    const ids = Array.isArray(e && e.ids) ? e.ids : [];
    const refs = [...new Set(ids)].map((id) => byId.get(id)).filter(Boolean);
    if (!refs.length) continue;
    const first = refs.find((i) => i.time) || refs[0];
    const starts = refs.map(startMs);
    pairs.push({
      start: Math.min(...starts),
      entry: {
        title: typeof e.title === 'string' && e.title ? e.title : refs[0].title,
        group: GROUPS.includes(e.group) ? e.group : first.group,
        time: first.time || null,
        sources: [...new Set(refs.map((i) => i.source))],
        flag: typeof e.flag === 'string' && e.flag ? e.flag : null,
        overdue: refs.some((i) => i.overdue),
      },
    });
  }
  return { offTopic: false, note, entries: sortEntries(pairs) };
}

export function rawEntries(items) {
  return sortEntries(items.map((i) => ({
    start: startMs(i),
    entry: { title: i.title, group: i.group, time: i.time || null, sources: [i.source], flag: null, overdue: !!i.overdue },
  })));
}
