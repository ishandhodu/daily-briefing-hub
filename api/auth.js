import { toNodeHandler } from 'better-auth/node';
import { accounts } from '../lib/accounts.js';

// Better Auth's endpoints: /api/auth/sign-in/social, /api/auth/callback/google,
// /api/auth/get-session, /api/auth/sign-out. Vercel only routes one path segment
// per [name] file, so vercel.json rewrites /api/auth/* here with the rest in ?__path=.

// The URL Better Auth should see. Works whether the platform passes the original
// path or the rewritten one.
export function authUrl(url) {
  const u = new URL(url, 'http://x');
  const rest = u.searchParams.get('__path');
  u.searchParams.delete('__path');
  let path = u.pathname;
  if (rest !== null && !path.startsWith('/api/auth/')) path = `/api/auth/${rest.replace(/^\/+/, '')}`;
  const qs = u.searchParams.toString();
  return path + (qs ? `?${qs}` : '');
}

export default async function handler(req, res) {
  try {
    const { auth, ensureSchema } = accounts();
    await ensureSchema();
    req.url = authUrl(req.url);
    return toNodeHandler(auth)(req, res);
  } catch (err) {
    console.error('auth: setup failed:', err.message);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: "Sign-in isn't available right now." }));
  }
}
