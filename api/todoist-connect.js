import { accounts, currentUser } from '../lib/accounts.js';
import { todoist, siteUrl, newState, stateCookie, clearStateCookie, stateMatches, redirect } from '../lib/connect.js';

// GET /api/todoist-connect starts "Connect Todoist"; Todoist sends the person back to the same
// address with ?code= (or ?error= if they said no). Register this address in the Todoist app.
export function makeTodoistConnect({ getUser, getConnections, env = process.env, fetchImpl = fetch }) {
  return async function handler(req, res) {
    const site = siteUrl(env, req);
    const back = (q) => redirect(res, `${site}/?${q}`, clearStateCookie);
    try {
      if (req.method !== 'GET') { res.statusCode = 405; return res.end(); }
      const user = await getUser(req);
      if (!user) return redirect(res, `${site}/`);
      if (!todoist.available(env)) return back('connect_error=todoist');
      const q = new URL(req.url, 'http://x').searchParams;

      if (!q.has('code') && !q.has('error')) {
        const state = newState();
        return redirect(res, todoist.authorizeUrl(env, state), stateCookie('todoist', state, site.startsWith('https:')));
      }
      if (q.has('error') || !stateMatches(req, 'todoist', q.get('state'))) return back('connect_error=todoist');
      const token = await todoist.exchange(env, q.get('code'), fetchImpl);
      await getConnections().save(user.id, 'todoist', token, await todoist.label(token, fetchImpl));
      return back('connected=todoist');
    } catch (err) {
      console.error('connect: todoist failed:', err.message);
      return back('connect_error=todoist');
    }
  };
}

export default makeTodoistConnect({ getUser: currentUser, getConnections: () => accounts().connections });
