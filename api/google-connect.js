import { accounts, currentUser } from '../lib/accounts.js';
import { siteUrl, newState, stateCookie, clearStateCookie, stateMatches, redirect } from '../lib/connect.js';
import { google, GOOGLE_TOOLS } from '../lib/google.js';

// GET /api/google-connect?tool=gcal|gmail starts "Connect Google Calendar" or "Connect Gmail".
// Google sends the person back to this same address with ?code= (or ?error= if they said no),
// so it must be listed as a redirect URI on the Google OAuth client. The tool rides in the state.
export function makeGoogleConnect({ getUser, getConnections, env = process.env, fetchImpl = fetch }) {
  return async function handler(req, res) {
    const site = siteUrl(env, req);
    const redirectUri = `${site}/api/google-connect`;
    const q = new URL(req.url, 'http://x').searchParams;
    let tool = q.get('tool') ?? String(q.get('state') || '').split('.')[0];
    if (!Object.hasOwn(GOOGLE_TOOLS, tool)) tool = null;
    const back = (r) => redirect(res, `${site}/?${r}=${tool ?? 'google'}`, clearStateCookie);
    try {
      if (req.method !== 'GET') { res.statusCode = 405; return res.end(); }
      const user = await getUser(req);
      if (!user) return redirect(res, `${site}/`);
      if (!tool || !google.available(env)) return back('connect_error');

      if (!q.has('code') && !q.has('error')) {
        const state = `${tool}.${newState()}`;
        return redirect(res, google.authorizeUrl(env, tool, redirectUri, state, user.email), stateCookie(tool, state, site.startsWith('https:')));
      }
      if (q.has('error') || !stateMatches(req, tool, q.get('state'))) return back('connect_error');
      const { refreshToken, email } = await google.exchange(env, tool, q.get('code'), redirectUri, fetchImpl);
      await getConnections().save(user.id, tool, refreshToken, email);
      return back('connected');
    } catch (err) {
      console.error(`connect: ${tool ?? 'google'} failed:`, err.message);
      return back('connect_error');
    }
  };
}

export default makeGoogleConnect({ getUser: currentUser, getConnections: () => accounts().connections });
