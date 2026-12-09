import { toNodeHandler } from 'better-auth/node';
import { accounts } from '../../lib/accounts.js';

// Better Auth's endpoints: /api/auth/sign-in/social, /api/auth/callback/google,
// /api/auth/get-session, /api/auth/sign-out.
export default async function handler(req, res) {
  try {
    const { auth, ensureSchema } = accounts();
    await ensureSchema();
    return toNodeHandler(auth)(req, res);
  } catch (err) {
    console.error('auth: setup failed:', err.message);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: "Sign-in isn't available right now." }));
  }
}
