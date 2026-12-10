import { readBody } from '../lib/auth.js';
import { accounts, currentUser } from '../lib/accounts.js';
import { trello, siteUrl, newState, stateCookie, clearStateCookie, stateMatches, redirect } from '../lib/connect.js';

// GET /api/trello-connect starts "Connect Trello". Trello sends the browser back to
// /?connect=trello&state=...#token=..., and the page POSTs { token, state } here.
export function makeTrelloConnect({ getUser, getConnections, env = process.env, fetchImpl = fetch }) {
  return async function handler(req, res) {
    const site = siteUrl(env, req);
    try {
      if (req.method === 'GET') {
        const user = await getUser(req);
        if (!user) return redirect(res, `${site}/`);
        if (!trello.available(env)) return redirect(res, `${site}/?connect_error=trello`);
        const state = newState();
        const returnUrl = `${site}/?connect=trello&state=${state}`;
        return redirect(res, trello.authorizeUrl(env, returnUrl), stateCookie('trello', state, site.startsWith('https:')));
      }
      if (req.method !== 'POST') return res.status(405).json({ error: 'Use GET or POST' });
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Sign in again.' });
      const { token, state } = readBody(req);
      res.setHeader('Set-Cookie', clearStateCookie);
      if (!trello.available(env) || !stateMatches(req, 'trello', state) || typeof token !== 'string' || !/^[A-Za-z0-9]{20,200}$/.test(token)) {
        return res.status(400).json({ error: "Trello wasn't connected. Try again." });
      }
      const username = await trello.check(env, token, fetchImpl);
      if (!username) return res.status(400).json({ error: "Trello wasn't connected. Try again." });
      await getConnections().save(user.id, 'trello', token, username);
      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error('connect: trello failed:', err.message);
      if (req.method === 'GET') return redirect(res, `${site}/?connect_error=trello`);
      return res.status(500).json({ error: "Trello wasn't connected. Try again." });
    }
  };
}

export default makeTrelloConnect({ getUser: currentUser, getConnections: () => accounts().connections });
