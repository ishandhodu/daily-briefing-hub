import { groupFor, formatTime } from '../today.js';
import { dayLabel } from './canvas.js';

const NAME = 'Trello';
const API = 'https://api.trello.com/1';
const fail = (error) => ({ name: NAME, configured: true, ok: false, items: [], error });

// The list whose cards fill "Projects in progress": the first list with "in progress" in its name,
// on any of the person's boards (or only on TRELLO_PROJECT_BOARD when set). Matching ignores case
// and punctuation, and only needs the wanted words to appear in the name.
export const PROJECT_LIST = 'in progress';
const norm = (t) => ` ${String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
export const nameMatches = (name, wanted) => norm(name).includes(norm(wanted));
// Boards checked for a projects list, so a person with many boards doesn't make many calls.
const MAX_BOARDS_SEARCHED = 10;

const MAX_PROJECTS = 30;
const excerpt = (text, n = 140) => {
  const t = String(text ?? '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1') // markdown links and images -> their text
    .replace(/[#*_`>~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

export function projectCard(card, bounds) {
  const due = card.due ? new Date(card.due) : null;
  const total = card.badges?.checkItems ?? 0;
  const url = typeof card.shortUrl === 'string' && card.shortUrl.startsWith('https://trello.com/') ? card.shortUrl : null;
  return {
    title: String(card.name ?? '').trim() || '(untitled)',
    url,
    due: due ? due.toISOString() : null,
    dueLabel: due ? dayLabel(due, bounds) : null,
    done: !!card.dueComplete,
    overdue: !!due && !card.dueComplete && due < bounds.start,
    labels: (Array.isArray(card.labels) ? card.labels : []).map((l) => String(l.name || l.color || '').trim()).filter(Boolean),
    checklist: total ? { done: card.badges.checkItemsChecked ?? 0, total } : null,
    excerpt: excerpt(card.desc),
  };
}

// Every open card in the project list, in board order. Problems here never fail the whole source.
async function fetchProjects(boards, auth, bounds, fetchImpl, wanted) {
  const result = { board: null, list: null, lists: [], cards: [], error: null };
  const candidates = (wanted.board ? boards.filter((b) => nameMatches(b.name, wanted.board)) : boards).slice(0, MAX_BOARDS_SEARCHED);
  try {
    for (const board of candidates) {
      const listsRes = await fetchImpl(`${API}/boards/${encodeURIComponent(board.id)}/lists?filter=open&fields=name&${auth}`);
      if (!listsRes.ok) return { ...result, board: board.name, error: `HTTP ${listsRes.status}` };
      const lists = await listsRes.json();
      const list = lists.find((l) => nameMatches(l.name, wanted.list));
      // A pinned board with no matching list still says which lists it has.
      if (!list) {
        if (wanted.board) return { ...result, board: board.name, lists: lists.map((l) => l.name) };
        continue;
      }
      const cardsRes = await fetchImpl(`${API}/lists/${encodeURIComponent(list.id)}/cards?fields=name,desc,due,dueComplete,labels,badges,shortUrl&${auth}`);
      if (!cardsRes.ok) return { ...result, board: board.name, list: list.name, error: `HTTP ${cardsRes.status}` };
      const cards = (await cardsRes.json()).slice(0, MAX_PROJECTS).map((c) => projectCard(c, bounds));
      return { ...result, board: board.name, list: list.name, lists: lists.map((l) => l.name), cards };
    }
    return result;
  } catch {
    return { ...result, error: 'Network error' };
  }
}

export async function fetchTrello(key, token, bounds, fetchImpl = fetch, wanted = {}) {
  if (!key || !token) return { name: NAME, configured: false, ok: true, items: [], error: null };
  try {
    const auth = `key=${encodeURIComponent(key)}&token=${encodeURIComponent(token)}`;
    const boardsRes = await fetchImpl(`${API}/members/me/boards?filter=open&fields=id,name&${auth}`);
    if (!boardsRes.ok) return fail(`HTTP ${boardsRes.status}`);
    const boards = await boardsRes.json();
    const projects = fetchProjects(boards, auth, bounds, fetchImpl, {
      board: wanted.board || null,
      list: wanted.list || PROJECT_LIST,
    });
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
    return { name: NAME, configured: true, ok: true, items, projects: await projects, error: null };
  } catch (err) {
    return { name: NAME, configured: true, ok: false, items: [], error: 'Network error' };
  }
}
