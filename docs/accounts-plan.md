# VEX accounts: plan and progress

Goal: turn VEX from a one-person app behind a shared password into an app anyone can sign up for, connect their own tools with one click, and come back to their saved history.

Branch: `accounts`. `main` is production: every push to `main` deploys https://ishan-briefing-hub.vercel.app. Work on `accounts` and merge when the owner says so.

## Status (2026-12-11): all five steps live

Open items, most useful first:
- Times are New York time for everyone (`TZ` in `lib/today.js`). Storing each person's time zone is the next real feature for users outside the US East Coast.
- Owner: set an OpenRouter credit limit (the only site-wide spending cap), and delete `APP_PASSWORD` from Vercel (unused).
- Previews share the live database and `BETTER_AUTH_SECRET`; give previews their own Neon branch before anyone else pushes branches.
- Google app is unverified (warning screen, 100-user cap, Gmail may need verification). Verification needs a custom domain and a demo video.
- Optional: `VITE_SUPPORT_EMAIL` for a contact line on /privacy and /terms.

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

1. **Google sign-in and the database**: done and live since 2026-12-10 (details below).
2. **One-click Todoist and Trello** through each service's OAuth: done on `accounts`; Connect for both tested on the preview, live since 2026-12-11 (see "Step 2").
3. **Google Calendar and Gmail** through Google OAuth: live since 2026-12-11 (see "Step 3"). Owner setup done. The Google app was published (In production, unverified) on 2026-12-11, so no test-user list is needed.
   - Unverified: users see Google's warning (Advanced, then Go to ...), and Google caps the app at 100 users. Gmail is a "restricted" scope; full verification would need a demo video, a custom domain and, for Gmail, a paid security assessment.
   - Babson Outlook is probably blocked by school IT. Personal Outlook.com accounts would work.
4. **Canvas:** students can't create API keys, so people paste their Canvas calendar feed link (Calendar → Calendar Feed), with instructions. Done on `accounts`: Connected tools -> Canvas -> Add link. `POST /api/connections {provider:'canvas', link}` checks it (https, a public host, a `/feeds/calendars/*.ics` path, fetches and must be a calendar), then saves it sealed as provider `canvas`, labelled with the host. It replaces `CANVAS_ICS_URL` in that person's brief.
5. **The morning job and a history view** of past days' briefs. Done on `accounts`:
   - `api/morning.js`: Vercel Schedules, static schedule `morning` in `vercel.json`, `45 5 * * *` America/New_York, private function target (`schedule/v1beta` trigger, no route, no CRON_SECRET). Picks people with a session active in the last 14 days who are owners or have a connection, builds with the default question through `buildBrief` (moved out of `api/briefing.js`, shared with the page), 3 at a time. Skips a run delivered more than 3 hours late. Logs counts only. Deletes briefs older than 60 days (`pruneBriefs`).
   - Preview schedules start inactive (Vercel's default); keep it that way, because previews share the live database and have no OpenRouter key. Test it once on production with `npx vercel@latest schedules invoke morning`.
   - `api/history.js`: `GET` lists the last 30 saved days before today as summaries; `GET ?day=` returns one day's payload. Menu -> Past briefs shows the list and a read-only day (to-dos with that day's ticks, meetings, email summary and action items, school).

## Final changes (2026-12-11, on `accounts`)

- Security review fixes: `lib/safe-fetch.js` for pasted feed links (https, every redirect and DNS answer checked for private addresses, 8 s / 2 MB caps); hourly-or-faster repeating events skipped; daily model limit claimed atomically in `vex_usage`; for the standard question the model can't go off-topic or hide items; security headers in `vercel.json`; zod pinned. `/api/morning` checked: 404 from the internet.
- Open from the review (not done): previews share the live database and secret; site-wide spending cap (set an OpenRouter credit limit); AAD on sealed tokens.
- No school-specific defaults: School inbox card = mail to any school address; Trello projects = first board with an in-progress list (owners can pin `TRELLO_PROJECT_BOARD`); weather falls back to New York.
- Guide lock (`mergeState` in `lib/store.js`): free during setup, locked when setup ends, then one change per 7 days (`profile.museChangedAt`, server-set only).
- Theme switcher only in Settings.
- `/privacy` and `/terms` (`src/Legal.tsx`, routed in `src/main.tsx`, rewrites in `vercel.json`), linked from sign-in and the profile. `VITE_SUPPORT_EMAIL` adds a contact line.
- Delete account (`DELETE /api/account`): revokes Trello and Google access, then deletes the user row; everything else cascades.
- Outlook Calendar through Microsoft sign-in was built and then dropped (2026-12-11): school accounts need IT approval, which blocked it. Removed from the code.

## Student and professor connectors (2026-12-11)

- Google Tasks (`gtasks`, `tasks.readonly`, `lib/sources/gtasks.js`) through the Google connect flow: tasks due today or overdue, as to-do items. Owner setup: enable Google Tasks API; add the scope under Data access.
- Another calendar link (`ical`): any calendar feed, checked like Canvas (`calendarLink` in `lib/connect.js`) and read as the `Other calendar` source. Covers Moodle, Blackboard, Brightspace, Apple, published Outlook calendars, timetables.
- Setup walkthrough's Connect step is now the real Connected tools card (resumes at that step after a connect, `sessionStorage vexSetupStep`). An empty brief with nothing connected shows "Connect your tools".
- Considered and skipped: Google Classroom and Outlook sign-in (school accounts usually need IT approval), Notion (no standard "due today").

## Step 1: where it stands

Done. Live on `main` since 2026-12-10, with real Google sign-in and Neon. Added after launch:
- A profile page (guide avatar, bottom left): account details, whether tools are connected, new briefs used today, devices with "Sign out of other devices" (Better Auth's `list-sessions` and `revoke-other-sessions`).
- `/api/me` GET also returns `user.since`, `access.tools` and `usage {briefs, limit}`.
- `OWNER_EMAILS` ignores quote marks pasted around emails.
- A brief saved for today before the person's tools were connected is rebuilt on open instead of staying empty all day (live).
- Left for the owner: remove `APP_PASSWORD` from Vercel (nothing reads it any more), and set a credit limit on the OpenRouter key.

- Quick test passed: Better Auth on PGlite creates its tables and VEX's, `GET /api/auth/get-session` returns `null`, and `POST /api/auth/sign-in/social` returns a Google URL with `redirect_uri` `<BETTER_AUTH_URL>/api/auth/callback/google`.
- `lib/db.js`: `getPool(env)` and `APP_SCHEMA` (`vex_state`, `vex_briefing`).
- `lib/accounts.js`: `makeAuth`, `makeSchemaCheck`, `accounts()`, `userFrom`, plus `currentUser(req)` (schema check, then session) and `isOwner(email, OWNER_EMAILS)`.
- `api/auth.js`: Better Auth's handler, after the schema check. Returns a plain 500 if the database is unreachable.
  - Not `api/auth/[...all].js`: in Vercel's zero-config routing (checked in the CLI's route builder), any `[name]` file matches exactly one path segment, so `/api/auth/sign-in/social` and `/api/auth/callback/google` would 404.
  - `vercel.json` rewrites `/api/auth/:path*` to `/api/auth?__path=:path*`. `authUrl()` rebuilds the path Better Auth expects, whether the function sees the original URL or the rewritten one.
  - Better Auth's Node adapter reads the body from the stream or from Vercel's parsed `req.body`, so POSTs work either way.
- `authBaseURL(env)` in `lib/accounts.js`: `BETTER_AUTH_URL`, else on previews `https://$VERCEL_BRANCH_URL`, else taken from the request (local).
- `lib/store.js`: `makeStore(pool)` with `getState`, `putState` (cleans input, merges profile, replaces a day's ticks or saves, keeps 60 days, refuses state over 256 KB), `getBrief`, `putBrief`.
- `api/me.js`: `GET` returns `{user, state}` (`state` is `null` the first time); `PUT` saves and returns the merged state.
- `api/briefing.js`: session user (injected `getUser`), non-owners get a source-free env, one saved brief per person per day (returned unless `refresh: true`), summary reused when the input hash matches, cap from `BRIEF_DAILY_LIMIT`. Model calls are counted when attempted, including failed ones. A failed save is logged and the brief is still returned.
- Removed `api/login.js` and `checkPassword`; `readBody` stays in `lib/auth.js`.
- Front end (`src/App.tsx`):
  - "Continue with Google" replaces the password form; mascot and intro panel kept. `?error=` from a failed callback shows a plain message and is removed from the address bar.
  - Loads `/api/me` directly (a 401 means signed out), which saves a round trip over `get-session` first.
  - First sign-in: the account is seeded from the old localStorage keys (or the Google first name), then those keys are removed so another person on the same browser doesn't inherit them. Theme is still cached in localStorage so the sign-in page has the right look.
  - Changes are saved with a debounced `PUT` (800 ms, and right away when the tab is hidden). Only changed fields and days are sent.
  - No more pruning on the client. Refresh and "Try again" send `refresh: true`. Sign out waits for the last save, then calls Better Auth.
  - The intro runs when `onboarded` is false; finishing it saves `onboarded: true`. "Replay the intro" is in the menu.
- Tests: 145 passing (118 at the start). New: `test/accounts.test.js` (PGlite, real HTTP), `test/store.test.js` (PGlite), `test/me.test.js`, plus the briefing caching, cap and owner tests in `test/api.test.js`. Shared helper `test/helpers/pglite.js`. `npm test` now runs `test/*.test.js` only.
- Also ran the real default exports end to end on PGlite through `DATABASE_URL`: signed out gives 401, first `/api/me` gives `state: null`, the seed `PUT` saves, a non-owner gets "No tools connected yet." and it is saved for the day, sign-out works.
- README and `.env.example` updated.

Checked on the `accounts` preview, 2026-12-10:
- [x] The `vercel.json` rewrite sends `/api/auth/get-session`, `/api/auth/sign-in/social` and `/api/auth/callback/google` to `api/auth.js` (open `/api/auth/get-session` on the preview: it should show `null`).
- [x] A real Google sign-in completes and lands back on `/`.
- [x] Previews: set `BETTER_AUTH_URL` for Production only, so previews use their branch address. Add that address's callback to the Google client, e.g. `https://<project>-git-accounts-<team>.vercel.app/api/auth/callback/google` (Google doesn't allow wildcards).
- [x] Neon's pooled connection string works with `pg` from functions (use the `-pooler` host).

## Step 2: where it stands

Code done and tested locally (161 tests); not yet tried with the real Todoist app or Trello key.

- Table `vex_connection (user_id, provider, token, label, created_at)`. Tokens are sealed with AES-256-GCM, key from HKDF over `BETTER_AUTH_SECRET` (`lib/connections.js`). A token that can't be opened (secret changed) is skipped, and the person reconnects.
- Todoist: `GET /api/todoist-connect` starts (state in a 10-minute HttpOnly cookie) and is also the OAuth redirect URL (`?code=` or `?error=`). Scope `data:read`. Ends at `/?connected=todoist` or `/?connect_error=todoist`.
- Trello: `GET /api/trello-connect` sends people to `trello.com/1/authorize` (scope `read`, never expires) with `return_url=<site>/?connect=trello&state=...`. Trello puts the token in the `#fragment`, so the page POSTs `{token, state}` back; the server checks the state cookie and asks Trello who the token belongs to before saving.
- `GET /api/connections` lists tools without tokens; `DELETE /api/connections?provider=` disconnects (Trello's token is also revoked).
- The brief: `sourceEnv(env, user, tokens)`. Everyone gets their own tokens; owners also get the server env tools. A person's own token wins over the env one.
- Not done: the onboarding "connect" step is still for show; Trello's "Projects in progress" board name defaults to the owner's (`TRELLO_PROJECT_BOARD`), so other people see no projects yet.

Owner setup for step 2:
1. Todoist: developer.todoist.com/appconsole.html -> Create a new app. Todoist allows one OAuth redirect URL per app: set it to the preview's `/api/todoist-connect` to test, then to `https://ishan-briefing-hub.vercel.app/api/todoist-connect` when merging. Put the Client ID and secret in Vercel as `TODOIST_CLIENT_ID` and `TODOIST_CLIENT_SECRET` (Production and Preview).
2. Trello: add `TRELLO_KEY` to Preview too. In trello.com/power-ups/admin -> the Power-Up -> API key, add both the live address and the preview address under Allowed origins.

## Step 3: where it stands

- Same OAuth client as sign-in. `GET /api/google-connect?tool=gcal|gmail` starts; Google returns to `/api/google-connect` (the tool rides in the state, `gcal.<random>`). `access_type=offline`, `prompt=consent`, `login_hint` = the signed-in email. Scopes `openid email` plus `calendar.readonly` or `gmail.readonly`; the granted scopes are checked, since people can untick a box.
- The refresh token is sealed in `vex_connection` (providers `gcal`, `gmail`), labelled with the Google account's email from the id_token.
- Each brief trades it for an access token (`lib/google.js`). `invalid_grant` shows "Google access ended. Connect it again on your profile" in Sources.
- Calendar (`lib/sources/gcal.js`): calendars ticked in Google Calendar (max 10), today's events, declined, cancelled and working-location events dropped, duplicates across calendars dropped. Shown under the existing `Google (personal)` source, labelled "Google Calendar".
- Gmail (`lib/sources/gmail-api.js`): same query and limits as the IMAP reader, metadata only (From, To, Cc, Subject, labels, Gmail's snippet). Tabs come from `CATEGORY_*` labels.
- A connected account wins over the owner's `GCAL_PERSONAL_ICS_URL` and Gmail app password.
- Disconnect revokes at Google only when the other Google tool isn't connected (Google's revoke ends every permission).
- Was in Testing (listed test users only, access ended after 7 days) until 2026-12-11; now In production, unverified.

Owner setup for step 3:

1. Google Cloud Console, same project as sign-in: APIs & Services -> Library -> enable **Google Calendar API** and **Gmail API**.
2. Google Auth Platform -> Data access -> Add or remove scopes: `.../auth/calendar.readonly` and `.../auth/gmail.readonly`.
3. Audience: published (In production). No test users needed.
4. Clients -> the web client -> Authorized redirect URIs: add `https://daily-briefing-hub-git-accounts-ishandh8-8391s-projects.vercel.app/api/google-connect` and `https://ishan-briefing-hub.vercel.app/api/google-connect`.

## Setup the owner has to do (needed before merging to main)

1. **Database:** in Vercel, open the project, then Storage → add Neon Postgres. That sets `DATABASE_URL`.
2. **Google OAuth client:** in Google Cloud Console, open APIs & Services → Credentials → Create OAuth client ID (Web application). Authorized redirect URIs:
   - `https://ishan-briefing-hub.vercel.app/api/auth/callback/google`
   - `http://localhost:3000/api/auth/callback/google`
   - the `accounts` branch preview address + `/api/auth/callback/google`, to test before merging
   - The consent screen only needs the basic scopes (email, profile) for step 1.
3. **Vercel env vars:**
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `BETTER_AUTH_SECRET` (any long random string, e.g. `openssl rand -base64 32`)
   - `BETTER_AUTH_URL=https://ishan-briefing-hub.vercel.app` (Production only; previews use their branch address)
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
