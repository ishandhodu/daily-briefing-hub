import { readBody } from '../lib/auth.js';
import { accounts, currentUser, isOwner, dailyLimit } from '../lib/accounts.js';
import { makeStore } from '../lib/store.js';
import { todayBounds } from '../lib/today.js';

// GET: who is signed in, their account details and their saved state (null the first time).
// PUT: save profile, theme, onboarding, ticked and saved items. Returns the merged state.
export function makeMeHandler({ getUser, getStore, getConnections = () => ({ list: async () => [] }), env = process.env, now = () => new Date() }) {
  return async function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'PUT') return res.status(405).json({ error: 'Use GET or PUT' });
    try {
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Sign in again.' });
      const store = getStore();
      if (req.method === 'GET') {
        const [state, brief, connected] = await Promise.all([
          store.getState(user.id),
          store.getBrief(user.id, todayBounds(now()).dateKey),
          getConnections().list(user.id),
        ]);
        return res.status(200).json({
          user: { name: user.name, email: user.email, image: user.image, since: user.since ?? null },
          // tools: whether this person's brief reads any tools, their own or the site's (OWNER_EMAILS).
          access: { tools: isOwner(user.email, env.OWNER_EMAILS) || connected.length > 0 },
          usage: { briefs: brief?.modelCalls ?? 0, limit: dailyLimit(env) },
          state,
        });
      }
      const state = await store.putState(user.id, readBody(req), now());
      return res.status(200).json({ state });
    } catch (err) {
      if (err.code === 'TOO_LARGE') return res.status(413).json({ error: 'Too much saved. Remove some saved items.' });
      console.error('me: unexpected error:', err.message);
      return res.status(500).json({ error: "Couldn't load your settings." });
    }
  };
}

export default makeMeHandler({
  getUser: currentUser,
  getStore: () => makeStore(accounts().pool),
  getConnections: () => accounts().connections,
});
