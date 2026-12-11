import { accounts, currentUser, isOwner } from '../lib/accounts.js';
import { PROVIDERS } from '../lib/connections.js';
import { readBody } from '../lib/auth.js';
import { todoist, trello, canvas, calendarLink } from '../lib/connect.js';
import { google, GOOGLE_TOOL_IDS } from '../lib/google.js';

const TOOLS = { todoist, trello, gcal: google, gmail: google, gtasks: google, canvas, ical: calendarLink };
const GOOGLE = GOOGLE_TOOL_IDS;
// Tools connected by pasting a link, and how each link is checked.
const LINKS = { canvas, ical: calendarLink };

// GET: each tool, whether it can be connected here and whether this person has.
// POST { provider: 'canvas' | 'ical', link }: check and save a pasted calendar feed link.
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
        const tool = Object.hasOwn(LINKS, body.provider) ? LINKS[body.provider] : null;
        if (!tool) return res.status(400).json({ error: 'Unknown tool.' });
        const checked = await tool.check(body.link, fetchImpl);
        if (checked.error) return res.status(400).json({ error: checked.error });
        await connections.save(user.id, body.provider, checked.link, checked.label);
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
