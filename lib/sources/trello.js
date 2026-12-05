import { groupFor, formatTime } from '../today.js';

const NAME = 'Trello';

export async function fetchTrello(key, token, bounds, fetchImpl = fetch) {
  if (!key || !token) return { name: NAME, configured: false, ok: true, items: [], error: null };
  try {
    const url = `https://api.trello.com/1/members/me/cards?fields=name,due,dueComplete&filter=open&key=${encodeURIComponent(key)}&token=${encodeURIComponent(token)}`;
    const res = await fetchImpl(url);
    if (!res.ok) return { name: NAME, configured: true, ok: false, items: [], error: `HTTP ${res.status}` };
    const items = [];
    for (const card of await res.json()) {
      if (!card.due || card.dueComplete) continue;
      const due = new Date(card.due);
      if (!(due >= bounds.start && due < bounds.end)) continue;
      items.push({
        id: '',
        source: NAME,
        kind: 'task',
        title: card.name,
        start: due.toISOString(),
        end: null,
        allDay: false,
        overdue: false,
        group: groupFor(due, false),
        time: formatTime(due),
      });
    }
    items.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    return { name: NAME, configured: true, ok: true, items, error: null };
  } catch (err) {
    return { name: NAME, configured: true, ok: false, items: [], error: 'Network error' };
  }
}
