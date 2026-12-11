import { accounts, currentUser, isOwner } from '../lib/accounts.js';
import { PROVIDERS } from '../lib/connections.js';
import { readBody } from '../lib/auth.js';
import { todoist, trello, canvas } from '../lib/connect.js';
import { google } from '../lib/google.js';
import { microsoft } from '../lib/microsoft.js';

const TOOLS = { todoist, trello, gcal: google, gmail: google, canvas, outlook: microsoft };
const GOOGLE = ['gcal', 'gmail'];

// GET: each tool, whether it can be connected here and whether this person has.
// POST { provider: 'canvas', link }: check and save a Canvas calendar feed link.
// DELETE ?provider=...: disconnect, and revoke the token with the service. Google's revoke ends every
// permission VEX has, so a Google token is only revoked when the other Google tool isn't connected.
export function makeConnectionsHandler({ getUser, getConnections, env = process.env, fetchImpl = fetch }) {
  return async function handler(req, res) {
    try {
      const user = await getUser(req);
      if (!user) return res.status(401).json({ error: 'Sign in again.' });
      const connections = getConnections();
      if (req.method === 'GET') {
        const list = await connections.list(user.id);
        const tools = Object.fromEntries(PROVIDERS.map((p) => {
          const c = list.find((x) => x.provider === p);
          return [p, { available: TOOLS[p].available(env), connected: Boolean(c), label: c?.label ?? null, since: c?.since ?? null }];
        }));
        return res.status(200).json({ owner: isOwner(user.email, env.OWNER_EMAILS), tools });
      }
      if (req.method === 'POST') {
        const body = readBody(req);
        if (body.provider !== 'canvas') return res.status(400).json({ error: 'Unknown tool.' });
        const checked = await canvas.check(body.link, fetchImpl);
        if (checked.error) return res.status(400).json({ error: checked.error });
        await connections.save(user.id, 'canvas', checked.link, checked.label);
        return res.status(200).json({ ok: true });
      }
      if (req.method === 'DELETE') {
        const provider = new URL(req.url, 'http://x').searchParams.get('provider');
        if (!PROVIDERS.includes(provider)) return res.status(400).json({ error: 'Unknown tool.' });
        const token = await connections.remove(user.id, provider);
        if (token && provider === 'trello') await trello.revoke(env, token, fetchImpl).catch(() => {});
        if (token && GOOGLE.includes(provider)) {
          const left = await connections.list(user.id);
          if (!left.some((c) => GOOGLE.includes(c.provider))) await google.revoke(token, fetchImpl).catch(() => {});
        }
        return res.status(200).json({ ok: true });
      }
      return res.status(405).json({ error: 'Use GET, POST or DELETE' });
    } catch (err) {
      console.error('connections: unexpected error:', err.message);
      return res.status(500).json({ error: "Couldn't load your connected tools." });
    }
  };
}

export default makeConnectionsHandler({ getUser: currentUser, getConnections: () => accounts().connections });
