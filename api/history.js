import { accounts, currentUser } from '../lib/accounts.js';
import { makeStore } from '../lib/store.js';
import { todayBounds } from '../lib/today.js';

export const HISTORY_DAYS = 30;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// A line for the list of past days: what the brief held, without the details.
export function daySummary(day, payload) {
  const entries = Array.isArray(payload?.entries) ? payload.entries : [];
  const sections = Array.isArray(payload?.email?.sections) ? payload.email.sections : [];
  return {
    day,
    status: payload?.status ?? 'empty',
    note: typeof payload?.note === 'string' ? payload.note : '',
    tasks: entries.filter((e) => e.kind === 'task').length,
    events: entries.filter((e) => e.kind === 'event').length,
    assignments: payload?.school?.assignments?.length ?? 0,
    emails: sections.filter((s) => s.key !== 'spam').reduce((n, s) => n + (s.emails?.length ?? 0), 0),
  };
}

// GET: the person's past briefs (the last HISTORY_DAYS saved days before today).
// GET ?day=YYYY-MM-DD: one past day's saved brief.
export function makeHistoryHandler({ getUser, getStore, now = () => new Date() }) {
  return async function handler(req, res) {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });
    try {
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Sign in again.' });
      const store = getStore();
      const today = todayBounds(now()).dateKey;
      const day = new URL(req.url, 'http://x').searchParams.get('day');
      if (day !== null) {
        if (!DAY.test(day)) return res.status(400).json({ error: 'Unknown day.' });
        const saved = await store.getBrief(user.id, day);
        if (!saved) return res.status(404).json({ error: 'No brief was saved that day.' });
        return res.status(200).json({ day, brief: saved.payload });
      }
      const list = await store.listBriefs(user.id, today, HISTORY_DAYS);
      return res.status(200).json({ days: list.map((b) => daySummary(b.day, b.payload)) });
    } catch (err) {
      console.error('history: unexpected error:', err.message);
      return res.status(500).json({ error: "Couldn't load your past briefs." });
    }
  };
}

export default makeHistoryHandler({ getUser: currentUser, getStore: () => makeStore(accounts().pool) });
