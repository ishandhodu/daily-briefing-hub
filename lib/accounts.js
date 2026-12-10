import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { fromNodeHeaders } from 'better-auth/node';
import { getPool, APP_SCHEMA } from './db.js';
import { makeConnections } from './connections.js';

// The site's address for sign-in links. Previews use their stable branch address,
// so one Google redirect URI per branch is enough. Unset locally: taken from the request.
export function authBaseURL(env = process.env) {
  if (env.BETTER_AUTH_URL) return env.BETTER_AUTH_URL;
  if (env.VERCEL_ENV === 'preview' && env.VERCEL_BRANCH_URL) return `https://${env.VERCEL_BRANCH_URL}`;
  return undefined;
}

// Sign in with Google, sessions kept in Postgres for 30 days.
export function makeAuth(pool, env = process.env) {
  const google = env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
    ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, prompt: 'select_account' } }
    : {};
  return betterAuth({
    database: pool,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: authBaseURL(env),
    socialProviders: google,
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24, cookieCache: { enabled: true, maxAge: 5 * 60 } },
  });
}

// Creates any missing tables once per server instance, so a fresh database needs no setup step.
export function makeSchemaCheck(auth, pool) {
  let ready = null;
  return () => {
    ready ??= (async () => {
      const { runMigrations } = await getMigrations(auth.options);
      await runMigrations();
      await pool.query(APP_SCHEMA);
    })().catch((err) => { ready = null; throw err; });
    return ready;
  };
}

let shared = null;
export function accounts(env = process.env) {
  if (!shared) {
    const pool = getPool(env);
    const auth = makeAuth(pool, env);
    shared = { pool, auth, ensureSchema: makeSchemaCheck(auth, pool), connections: makeConnections(pool, env.BETTER_AUTH_SECRET) };
  }
  return shared;
}

// The signed-in user for a Node request, or null.
export async function userFrom(auth, req) {
  const s = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!s?.user) return null;
  const since = s.user.createdAt ? new Date(s.user.createdAt).toISOString() : null;
  return { id: s.user.id, email: s.user.email, name: s.user.name, image: s.user.image ?? null, since };
}

// For API routes: the signed-in user of a request, with the tables made sure of first.
export async function currentUser(req) {
  const { auth, ensureSchema } = accounts();
  await ensureSchema();
  return userFrom(auth, req);
}

// Owners (OWNER_EMAILS, comma-separated) get the tools configured in the server env.
// Quote marks and spaces around each email are ignored, since they are easy to paste in by mistake.
export function isOwner(email, ownerEmails = '') {
  if (!email) return false;
  const owners = (ownerEmails ?? '').split(',').map((e) => e.trim().replace(/^["']+|["']+$/g, '').trim().toLowerCase()).filter(Boolean);
  return owners.includes(email.trim().toLowerCase());
}

// New briefs (model calls) each person can make a day.
export function dailyLimit(env) {
  const n = Number(env.BRIEF_DAILY_LIMIT);
  return env.BRIEF_DAILY_LIMIT !== undefined && env.BRIEF_DAILY_LIMIT !== '' && Number.isInteger(n) && n >= 0 ? n : 10;
}
