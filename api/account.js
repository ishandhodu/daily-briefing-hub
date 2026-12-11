import { accounts, currentUser } from '../lib/accounts.js';
import { trello } from '../lib/connect.js';
import { google } from '../lib/google.js';

// DELETE: delete the signed-in person's account and everything VEX keeps about them. Access VEX
// holds at Trello and Google is revoked first (best effort); then the user row goes, and the
// database deletes their sessions, settings, briefs, usage and connections with it (on delete cascade).
export function makeAccountHandler({ getUser, getConnections, getPool, env = process.env, fetchImpl = fetch }) {
  return async function handler(req, res) {
    if (req.method !== 'DELETE') return res.status(405).json({ error: 'Use DELETE' });
    try {
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Sign in again.' });
      const tokens = await getConnections().tokens(user.id);
      const revokes = [];
      if (tokens.trello && env.TRELLO_KEY) revokes.push(trello.revoke(env, tokens.trello, fetchImpl));
      // One Google revoke ends every permission VEX has, so one token is enough.
      const googleToken = tokens.gcal || tokens.gmail || tokens.gtasks;
      if (googleToken) revokes.push(google.revoke(googleToken, fetchImpl));
      await Promise.allSettled(revokes);
      await getPool().query('delete from "user" where id = $1', [user.id]);
      return res.status(200).json({ ok: true });
    } catch (err) {
      console.error('account: delete failed:', err.message);
      return res.status(500).json({ error: "Couldn't delete your account. Try again." });
    }
  };
}

export default makeAccountHandler({
  getUser: currentUser,
  getConnections: () => accounts().connections,
  getPool: () => accounts().pool,
});
