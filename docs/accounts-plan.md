# VEX accounts: plan and progress

Goal: turn VEX from a one-person app behind a shared password into an app anyone can sign up for, connect their own tools with one click, and come back to their saved history.

Branch: `accounts`. `main` is production: every push to `main` deploys https://ishan-briefing-hub.vercel.app, so keep this work off `main` until the setup below is done.

## Decisions already made

- **Sign-in:** Better Auth with Google ("Continue with Google"), replacing the shared password (`APP_PASSWORD`, `api/login.js`).
- **Database:** Postgres on Neon, added through Vercel's Marketplace, which sets `DATABASE_URL`.
- **Keep the AI brief.** Keep its cost low:
  - One saved brief per person per day. Opening VEX shows the saved copy; only Refresh builds a new one.
  - On Refresh, skip the model call if the gathered items and emails haven't changed (compare an input hash with the saved one).
  - A daily cap on model calls per person (env `BRIEF_DAILY_LIMIT`, default 10).
  - A credit limit set on the OpenRouter key.
- **Privacy guard until per-person connectors exist:**
  - Only emails in `OWNER_EMAILS` get the tools configured in the server env (Todoist, Trello, Canvas, calendars, Gmail).
  - Anyone else who signs in gets an empty brief ("no tools connected yet").
- **Onboarding:** shown on a person's first sign-in only, plus a "Replay the intro" menu item so it can still be demoed.
- **Front end:** call Better Auth's endpoints with plain `fetch` rather than the client library:
  - `POST /api/auth/sign-in/social {provider:'google', callbackURL:'/'}` returns `{url}`; send the browser there.
  - `GET /api/auth/get-session` returns `null` or `{user, session}`.
  - `POST /api/auth/sign-out`

## The five steps

1. **Google sign-in and the database** (in progress, details below).
2. **One-click Todoist and Trello** through each service's OAuth.
3. **Google Calendar and Gmail** through Google OAuth, in Google's testing mode:
   - Reading Gmail is a "restricted" scope, so up to 100 listed test users can use it until Google approves the app, which needs a paid security assessment.
   - Babson Outlook is probably blocked by school IT. Personal Outlook.com accounts would work.
4. **Canvas:** students can't create API keys, so people paste their Canvas calendar feed link (Calendar → Calendar Feed), with instructions.
5. **The morning job and a history view** of past days' briefs.

## Step 1: where it stands

Done, not yet tested:
- Installed `better-auth` and `pg`; dev dependencies `@electric-sql/pglite` and `@electric-sql/pglite-socket` (an in-process Postgres for local tests, since this machine has no Postgres or Docker).
- `lib/db.js`: `getPool(env)` (a `pg` pool from `DATABASE_URL`), plus `APP_SCHEMA` for VEX's two tables:
  - `vex_state (user_id, data jsonb)` for profile, theme, ticked tasks and saved items
  - `vex_briefing (user_id, day, input_hash, payload jsonb, model_calls)`, one row per person per day
- `lib/accounts.js`:
  - `makeAuth(pool, env)`: Better Auth with Google, 30-day sessions
  - `makeSchemaCheck(auth, pool)`: creates missing Better Auth and VEX tables once per server instance, so no separate migration step is needed
  - `accounts(env)`: the shared instance
  - `userFrom(auth, req)`: the signed-in user, or `null`

Was about to run a quick test: start PGlite with `PGLiteSocketServer` on a local port, point a `pg.Pool` (max 1) at it, run the schema check, mount `toNodeHandler(auth)` on an `http` server, and confirm `GET /api/auth/get-session` returns `null` and `POST /api/auth/sign-in/social` returns a Google URL. Note: macOS has no `timeout` command.

Still to do in step 1:
- [ ] `api/auth/[...all].js`: `export default toNodeHandler(accounts().auth)` (call `ensureSchema()` first).
- [ ] `lib/store.js`: `getState`, `putState` (merge, size limits; keep about 60 days of ticked and saved items), `getBrief`, `putBrief`.
- [ ] `api/me.js`: `GET` returns the user and their saved state; `PUT` saves profile, theme, ticked and saved items.
- [ ] `api/briefing.js`:
  - Replace the password check with the session user, injected as `getUser` so tests can stub it.
  - Give non-owners a source-free env.
  - Add daily caching, the input hash, the daily cap, and `refresh: true` from the Refresh button.
- [ ] Delete `api/login.js` and `checkPassword`. Keep `readBody`.
- [ ] Front end (`src/App.tsx`):
  - The sign-in page's form becomes a "Continue with Google" button. Keep the mascot and intro panel.
  - Show `?error=` from a failed callback.
  - Load the session, then `/api/me`.
  - If the server has no state yet, seed it from the old localStorage keys (`museTheme`, `museProfile`, `museDone:v1`, `museSaved:v1`).
  - Save changes with a debounced `PUT`.
  - Stop pruning old days on the client.
  - Refresh sends `refresh: true`.
  - Sign out calls Better Auth.
  - Onboarding runs on first sign-in only, plus the Replay menu item.
- [ ] Tests:
  - Update `test/api.test.js` to the injected `getUser`.
  - Add store tests against PGlite.
  - Keep all existing tests passing (118 at the start of this step).
- [ ] Update `README.md` and `.env.example`.

## Setup the owner has to do (needed before merging to main)

1. **Database:** in Vercel, open the project, then Storage → add Neon Postgres. That sets `DATABASE_URL`.
2. **Google OAuth client:** in Google Cloud Console, open APIs & Services → Credentials → Create OAuth client ID (Web application). Authorized redirect URIs:
   - `https://ishan-briefing-hub.vercel.app/api/auth/callback/google`
   - `http://localhost:3000/api/auth/callback/google`
   - The consent screen only needs the basic scopes (email, profile) for step 1.
3. **Vercel env vars:**
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `BETTER_AUTH_SECRET` (any long random string, e.g. `openssl rand -base64 32`)
   - `BETTER_AUTH_URL=https://ishan-briefing-hub.vercel.app`
   - `OWNER_EMAILS` (comma-separated)
   - optional: `BRIEF_DAILY_LIMIT`
4. After merging and deploying, remove `APP_PASSWORD`.

## Project notes for whoever picks this up

- Stack:
  - Front end: Vite 8, React 19, TypeScript, Tailwind v4.
  - Back end: Vercel Node functions in `api/`, with shared code in `lib/`.
  - No component or icon libraries.
- Commands:
  - `npm test` runs the `node:test` suite in `test/`.
  - `npm run build` runs `tsc`, then the Vite build.
- The AI model goes through OpenRouter (`OPENROUTER_API_KEY`). If the model fails, the API returns the raw list (`status: 'model_error'`) and the UI still works.
- Sensitive Vercel env values can't be read back with `vercel env pull`.
- Themes use `data-theme` on `<html>` (`focus`, `editorial`, `night`); stored values are JSON strings.
- User-facing copy is plain and short. Never use the word "Muse" on the page; old storage keys keep that name only so saved preferences survive.
