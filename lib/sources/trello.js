import { groupFor, formatTime } from '../today.js';

const NAME = 'Trello';
const API = 'https://api.trello.com/1';
const fail = (error) => ({ name: NAME, configured: true, ok: false, items: [], error });

export async function fetchTrello(key, token, bounds, fetchImpl = fetch) {
  if (!key || !token) return { name: NAME, configured: false, ok: true, items: [], error: null };
  try {
    const auth = `key=${encodeURIComponent(key)}&token=${encodeURIComponent(token)}`;
    const boardsRes = await fetchImpl(`${API}/members/me/boards?filter=open&fields=id&${auth}`);
    if (!boardsRes.ok) return fail(`HTTP ${boardsRes.status}`);
    const boards = await boardsRes.json();
    const responses = await Promise.all(
      boards.map((b) => fetchImpl(`${API}/boards/${encodeURIComponent(b.id)}/cards?fields=name,due,dueComplete&filter=open&${auth}`)),
    );
    const bad = responses.find((r) => !r.ok);
    if (bad) return fail(`HTTP ${bad.status}`);
    const cards = (await Promise.all(responses.map((r) => r.json()))).flat();
    const items = [];
    for (const card of cards) {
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
