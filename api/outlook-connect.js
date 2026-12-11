import { accounts, currentUser } from '../lib/accounts.js';
import { siteUrl, newState, stateCookie, clearStateCookie, stateMatches, redirect } from '../lib/connect.js';
import { microsoft } from '../lib/microsoft.js';

// GET /api/outlook-connect starts "Connect Outlook"; Microsoft sends the person back to the same
// address with ?code= (or ?error= if they said no). Register this address on the Microsoft app.
export function makeOutlookConnect({ getUser, getConnections, env = process.env, fetchImpl = fetch }) {
  return async function handler(req, res) {
    const site = siteUrl(env, req);
    const redirectUri = `${site}/api/outlook-connect`;
    const back = (q) => redirect(res, `${site}/?${q}`, clearStateCookie);
    try {
      if (req.method !== 'GET') { res.statusCode = 405; return res.end(); }
      const user = await getUser(req);
      if (!user) return redirect(res, `${site}/`);
      if (!microsoft.available(env)) return back('connect_error=outlook');
      const q = new URL(req.url, 'http://x').searchParams;

      if (!q.has('code') && !q.has('error')) {
        const state = newState();
        return redirect(res, microsoft.authorizeUrl(env, redirectUri, state), stateCookie('outlook', state, site.startsWith('https:')));
      }
      if (q.has('error') || !stateMatches(req, 'outlook', q.get('state'))) return back('connect_error=outlook');
      const { refreshToken, label } = await microsoft.exchange(env, q.get('code'), redirectUri, fetchImpl);
      await getConnections().save(user.id, 'outlook', refreshToken, label);
      return back('connected=outlook');
    } catch (err) {
      console.error('connect: outlook failed:', err.message);
      return back('connect_error=outlook');
    }
  };
}

export default makeOutlookConnect({ getUser: currentUser, getConnections: () => accounts().connections });
