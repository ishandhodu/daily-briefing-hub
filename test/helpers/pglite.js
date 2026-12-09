// An in-process Postgres for tests: PGlite behind a local socket, reached through a normal pg pool.
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';

export async function startPostgres() {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: 0 });
  await server.start();
  // PGlite runs one connection at a time.
  const pool = new pg.Pool({ connectionString: `postgres://postgres@${server.getServerConn()}/postgres`, max: 1 });
  return {
    pool,
    async stop() {
      await pool.end();
      await server.stop();
      await db.close();
    },
  };
}

// Settings for a Better Auth instance under test.
export const AUTH_ENV = {
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  BETTER_AUTH_SECRET: 'kQ8vN2xR7pL4mT9wZ3cF6hJ1sD5gA0bE',
  BETTER_AUTH_URL: 'http://localhost:3000',
};

// Makes a user with a live session, as a finished Google sign-in would, and returns
// the signed session cookie a browser would send.
export async function signedInCookie(auth, { email, name = 'Test Person' }) {
  const { createHmac } = await import('node:crypto');
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.createUser({ email, name, emailVerified: true });
  const session = await ctx.internalAdapter.createSession(user.id);
  const sig = createHmac('sha256', ctx.secret).update(session.token).digest('base64');
  return { user, cookie: `${ctx.authCookies.sessionToken.name}=${encodeURIComponent(`${session.token}.${sig}`)}` };
}
