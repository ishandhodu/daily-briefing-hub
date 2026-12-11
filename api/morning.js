// The morning job: before people wake up, build today's brief for everyone who used VEX
// in the last two weeks and has tools, so opening VEX is instant. Run by Vercel Schedules
// (vercel.json "schedules.morning"), never from the web: the function has no public route.
import { handleSchedule } from '@vercel/schedules';
import { accounts, isOwner } from '../lib/accounts.js';
import { makeStore, KEEP_DAYS } from '../lib/store.js';
import { gatherToday } from '../lib/gather.js';
import { askModel } from '../lib/model.js';
import { buildBrief } from './briefing.js';
import { DEFAULT_QUESTION as QUESTION } from '../lib/prompt.js';
import { todayBounds } from '../lib/today.js';

export const config = { maxDuration: 300 };

export { DEFAULT_QUESTION as QUESTION } from '../lib/prompt.js';
export const ACTIVE_DAYS = 14;
const AT_ONCE = 3;
// After an outage Vercel delivers missed runs late; a brief built at noon isn't a morning brief.
const LATE_MS = 3 * 60 * 60 * 1000;

// People signed in on any device in the last `days` days.
export async function activeUsers(pool, days = ACTIVE_DAYS) {
  const { rows } = await pool.query(
    `select distinct u.id, u.email, u.name from "user" u join "session" s on s."userId" = u.id
     where s."updatedAt" > now() - make_interval(days => $1)`, [days]);
  return rows;
}

// Returns counts only: the logs never name anyone.
export async function runMorning({ users, getTokens, saveToken = async () => {}, store, env, when, gather, ask }) {
  const result = { built: 0, skipped: 0, failed: 0 };
  const queue = [...users];
  const worker = async () => {
    for (let user = queue.shift(); user; user = queue.shift()) {
      try {
        const tokens = await getTokens(user.id);
        if (!isOwner(user.email, env.OWNER_EMAILS) && Object.keys(tokens).length === 0) { result.skipped += 1; continue; }
        await buildBrief({ user, question: QUESTION, when, env, store, tokens, gather, ask, saveToken: (p, t) => saveToken(user.id, p, t) });
        result.built += 1;
      } catch (err) {
        result.failed += 1;
        console.error('morning: one brief failed:', err.message);
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return result;
}

export const POST = handleSchedule(async (metadata) => {
  const when = new Date();
  if (when - new Date(metadata.scheduledAt) > LATE_MS) {
    console.warn('morning: run delivered too late, skipped');
    return;
  }
  const { pool, connections, ensureSchema } = accounts();
  await ensureSchema();
  const result = await runMorning({
    users: await activeUsers(pool),
    getTokens: (id) => connections.tokens(id),
    saveToken: (id, provider, token) => connections.updateToken(id, provider, token),
    store: makeStore(pool),
    env: process.env,
    when,
    gather: gatherToday,
    ask: askModel,
  });
  // Past briefs are kept as long as ticks and saves: KEEP_DAYS.
  const pruned = await makeStore(pool).pruneBriefs(todayBounds(new Date(when - KEEP_DAYS * 864e5)).dateKey).catch(() => 0);
  console.log(`morning: built ${result.built}, skipped ${result.skipped}, failed ${result.failed}, removed ${pruned} old`);
});
