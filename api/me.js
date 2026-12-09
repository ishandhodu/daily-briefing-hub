import { readBody } from '../lib/auth.js';
import { accounts, currentUser } from '../lib/accounts.js';
import { makeStore } from '../lib/store.js';

// GET: who is signed in and their saved state (null the first time).
// PUT: save profile, theme, onboarding, ticked and saved items. Returns the merged state.
export function makeMeHandler({ getUser, getStore, now = () => new Date() }) {
  return async function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'PUT') return res.status(405).json({ error: 'Use GET or PUT' });
    try {
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Sign in again.' });
      const store = getStore();
      if (req.method === 'GET') {
        return res.status(200).json({ user: { name: user.name, email: user.email, image: user.image }, state: await store.getState(user.id) });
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
});
