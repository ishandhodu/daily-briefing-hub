import { createHash } from 'node:crypto';
import { readBody } from '../lib/auth.js';
import { accounts, currentUser, isOwner, dailyLimit } from '../lib/accounts.js';
import { makeStore } from '../lib/store.js';
import { gatherToday } from '../lib/gather.js';
import { buildPrompt, DEFAULT_QUESTION } from '../lib/prompt.js';
import { askModel, parseModelReply, rawEntries, rawEmails, forModel } from '../lib/model.js';
import { todayBounds } from '../lib/today.js';

export const config = { maxDuration: 60 };

const RAW_LIST = "Couldn't build today's briefing. Here is the raw list:";
const LIMIT_REACHED = "You've reached today's limit for new briefs. Here is the raw list:";

export { dailyLimit };

// Same question, items and emails give the same hash, so the saved summary can be reused.
export function inputHash(question, items, emails) {
  return createHash('sha256').update(JSON.stringify({ question, items, emails })).digest('hex');
}

// Each person's own connected tools, plus (for owners only) the tools set in the server env.
export function sourceEnv(env, user, tokens = {}) {
  const out = isOwner(user.email, env.OWNER_EMAILS) ? { ...env } : { OPENROUTER_API_KEY: env.OPENROUTER_API_KEY };
  if (tokens.todoist) out.TODOIST_TOKEN = tokens.todoist;
  if (tokens.trello && env.TRELLO_KEY) {
    out.TRELLO_KEY = env.TRELLO_KEY;
    out.TRELLO_TOKEN = tokens.trello;
  }
  if (tokens.canvas) out.CANVAS_ICS_URL = tokens.canvas;
  if (tokens.outlook && env.MS_CLIENT_ID && env.MS_CLIENT_SECRET) {
    out.MS_CLIENT_ID = env.MS_CLIENT_ID;
    out.MS_CLIENT_SECRET = env.MS_CLIENT_SECRET;
    out.OUTLOOK_REFRESH_TOKEN = tokens.outlook;
  }
  if ((tokens.gcal || tokens.gmail) && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    out.GOOGLE_CLIENT_ID = env.GOOGLE_CLIENT_ID;
    out.GOOGLE_CLIENT_SECRET = env.GOOGLE_CLIENT_SECRET;
    if (tokens.gcal) out.GCAL_REFRESH_TOKEN = tokens.gcal;
    if (tokens.gmail) out.GMAIL_REFRESH_TOKEN = tokens.gmail;
  }
  return out;
}

const NO_CONNECTIONS = { tokens: async () => ({}), updateToken: async () => {} };

// Builds (or reuses) one person's brief for the day and saves it. Shared by the page and the
// morning job. Returns the payload the page shows.
export async function buildBrief({ user, question, refresh = false, when, env, store, tokens, gather, ask, saveToken = async () => {} }) {
  const day = todayBounds(when).dateKey;
  const saved = await store.getBrief(user.id, day);
  // Opening VEX shows today's saved brief; only Refresh builds a new one. The exception is a brief
  // saved before this person's tools were connected: it would stay empty all day, so it is rebuilt.
  const builtWithoutTools = saved && !(saved.payload.sources ?? []).some((s) => s.configured);
  const stale = builtWithoutTools && (isOwner(user.email, env.OWNER_EMAILS) || Object.keys(tokens).length > 0);
  if (saved && refresh !== true && !stale) return saved.payload;

  const { items, emails = [], sources, school = { assignments: [] }, projects = null, refreshed = {} } = await gather(sourceEnv(env, user, tokens), when);
  for (const [provider, token] of Object.entries(refreshed)) {
    await saveToken(provider, token).catch((err) => console.error('briefing: token save failed:', err.message));
  }
  const hash = inputHash(question, items, emails);
  let modelCalls = saved?.modelCalls ?? 0;
  const finish = async (payload) => {
    try {
      await store.putBrief(user.id, day, { inputHash: hash, payload, modelCalls });
    } catch (err) {
      console.error('briefing: save failed:', err.message);
    }
    return payload;
  };

  // Sections the model never touches ride along with every answer.
  const extra = { school, projects };
  if (!items.length && !emails.length) {
    const message = sources.some((s) => s.configured) ? 'Nothing due or scheduled today.' : 'No tools connected yet.';
    return finish({ status: 'empty', message, sources, ...extra });
  }
  const fallback = (message = RAW_LIST) => finish({
    status: 'model_error',
    message,
    entries: rawEntries(items),
    email: rawEmails(emails),
    sources,
    ...extra,
  });
  if (!env.OPENROUTER_API_KEY) return fallback();
  // Only spam tabs (Promotions, Social, Forums) and nothing due: no model needed.
  if (!items.length && !emails.some(forModel)) {
    return finish({ status: 'ok', note: '', entries: [], email: rawEmails(emails), sources, ...extra });
  }
  // Nothing changed since the saved summary: reuse it instead of asking the model again.
  if (saved && saved.inputHash === hash && ['ok', 'offtopic'].includes(saved.payload.status)) {
    return finish({ ...saved.payload, sources, ...extra });
  }
  const claimed = await store.claimModelCall(user.id, day, dailyLimit(env));
  if (claimed === null) return fallback(LIMIT_REACHED);
  modelCalls = Math.max(modelCalls + 1, claimed);

  let reply;
  try {
    const prompt = buildPrompt(question, items, day, emails);
    reply = parseModelReply(await ask(prompt, env.OPENROUTER_API_KEY), items, emails, { wholeDay: question === DEFAULT_QUESTION });
  } catch (err) {
    console.error('briefing: model failed:', err.message);
    return fallback();
  }
  if (reply.offTopic) return finish({ status: 'offtopic', message: reply.note || 'I only answer questions about your day.', sources, ...extra });
  if (!reply.entries.length && !(reply.email && reply.email.summary)) return fallback();
  return finish({ status: 'ok', note: reply.note, entries: reply.entries, email: reply.email, sources, ...extra });
}

export function makeBriefingHandler({ gather, ask, env, now, getUser, getStore, getConnections = () => NO_CONNECTIONS }) {
  return async function handler(req, res) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
    const body = readBody(req);
    try {
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Sign in again.' });
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (!question) return res.status(400).json({ error: 'Type a question or use the default.' });
      if (question.length > 500) return res.status(400).json({ error: 'Keep the question under 500 characters.' });
      const connections = getConnections();
      const tokens = await connections.tokens(user.id);
      const payload = await buildBrief({
        user, question, refresh: body.refresh === true, when: now(), env, store: getStore(), tokens, gather, ask,
        saveToken: (provider, token) => connections.updateToken(user.id, provider, token),
      });
      return res.status(200).json(payload);
    } catch (err) {
      console.error('briefing: unexpected error:', err.message);
      return res.status(500).json({ error: "Couldn't build today's briefing." });
    }
  };
}

export default makeBriefingHandler({
  gather: gatherToday,
  ask: askModel,
  env: process.env,
  now: () => new Date(),
  getUser: currentUser,
  getStore: () => makeStore(accounts().pool),
  getConnections: () => accounts().connections,
});
