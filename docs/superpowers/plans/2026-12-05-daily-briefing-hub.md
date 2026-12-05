# Daily Briefing Hub Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A password-protected page with tabbed links and an **Ask** box that answers "What do I have to do today?" from Todoist, Trello, Canvas, two Google calendars and Outlook.

**Architecture:** A static page (`index.html`, `css/style.css`, `js/links.js`, `js/app.js`) on Vercel, plus two Vercel functions: `api/login.js` checks the password, and `api/briefing.js` fetches every source in parallel, keeps only today's items (Eastern time), and asks the model to merge them. The model returns item **ids**, not free text, so the page can only show items that really came from the accounts. Source code for fetching, time math and the model lives in `lib/` as small pure modules tested with `node --test`.

**Tech Stack:** Plain HTML/CSS/JS (no framework, no build step). Node 24 ESM Vercel functions. `node-ical` (0.27.x) for ICS feeds. OpenRouter Responses API. Tests: built-in `node:test` + `node:assert/strict`, with fetch injected so no test touches the network.

**Spec:** `PROPOSAL.md` (repo root). Read its "What the user does", "Data", "Features" and "States and their tests" sections before any task.

## Global Constraints

- Time zone for "today": `America/New_York`. Groups: morning = before 12:00, afternoon = 12:00–16:59, evening = 17:00 onward, anytime = all-day or no time.
- Model: `deepseek/deepseek-v4.1-flash-1017` (the only model the class key allows), via `POST https://openrouter.ai/api/v1/responses`, same as `oim3690/api/ask.js`.
- Env vars (Vercel only, never in the repo): `APP_PASSWORD`, `OPENROUTER_API_KEY`, `TODOIST_TOKEN`, `TRELLO_KEY`, `TRELLO_TOKEN`, `CANVAS_ICS_URL`, `GCAL_PERSONAL_ICS_URL`, `GCAL_BUSINESS_ICS_URL`, `OUTLOOK_ICS_URL`. A missing source var means that source is "not set up", not an error.
- Source display names, exactly: `Todoist`, `Trello`, `Canvas`, `Google (personal)`, `Google (business)`, `Outlook`.
- Exact copy from the spec: `What do I have to do today?` · `Wrong password.` · `Type a question or use the default.` · `Checking Todoist, Trello, Canvas and calendars…` · `Nothing due or scheduled today.` · `Couldn't reach {name}. Items from {name} are missing.` · `Couldn't build today's briefing. Here is the raw list:` · `Try again`.
- Unconfigured Outlook shows: `Outlook isn't connected, so school meetings are left out.` Other unconfigured sources: `{name} isn't set up yet.`
- Nothing is stored server-side. The password is kept in `sessionStorage` only and sent with each request.
- Each source fetch times out after 8 seconds. One failing source never fails the whole briefing.
- No email contents are ever fetched. Only titles and times go to the model.
- `package.json` has `"type": "module"`; only runtime dependency is `node-ical`.
- Work on branch `build-app`. Don't deploy to production. The landing page at `ishan-briefing-hub.vercel.app` stays until Ishan says to switch.

## Review Focus

1. **All-day ICS events and 11:59 PM due dates** (common for Canvas) must land on the correct Eastern date, not one day off because of UTC. → Task 2 tests `all-day event on today's date is included; tomorrow's is not` and `23:59 Eastern due time counts as today`.
2. **Recurring meetings with a cancelled or moved occurrence** (EXDATE / RECURRENCE-ID) must show once, on the right day, or not at all if cancelled. → Task 2 tests `weekly event expands to today`, `EXDATE removes today's occurrence`, `moved occurrence uses its new time`.
3. **Model reply wrapped in ```json fences, extra prose, or invented ids** → strip fences; drop entries whose ids aren't real; if nothing parses, fall back to the raw list. → Task 4 tests `parses fenced JSON`, `drops unknown ids`, `throws on unparseable reply`.
4. **One slow source** must not stall the briefing. → Task 4 test `a source that never resolves is reported failed after the timeout`.
5. **Titles containing HTML** (`<b>`, `<script>`) must render as text. → Task 6 builds every item with `textContent`, never `innerHTML`; manual check M7.

---

## Shared types (referenced by every task)

```js
// Item: one thing from one source, already filtered to today.
{ id: 'td1', source: 'Todoist', kind: 'task'|'assignment'|'event',
  title: string, start: string|null /* ISO */, end: string|null,
  allDay: boolean, overdue: boolean, group: 'morning'|'afternoon'|'evening'|'anytime',
  time: string|null /* '9:00 AM', or '9:00 AM – 10:00 AM' for timed events */ }

// SourceResult: what each fetcher returns. Never throws.
{ name: string, configured: boolean, ok: boolean, items: Item[], error: string|null }

// Entry: one merged line shown on the page (built in code from model output + Items).
{ title: string, group, time: string|null, sources: string[], flag: string|null, overdue: boolean }
```

Item ids are a source prefix plus a counter: `td` Todoist, `tr` Trello, `cv` Canvas, `gp` Google (personal), `gb` Google (business), `ol` Outlook. `gatherToday` (Task 4) assigns them; fetchers may leave `id` empty.

---

### Task 1: Project setup and time helpers

**Files:**
- Create: `package.json`, `lib/today.js`, `test/today.test.js`, `.env.example`
- Modify: `.gitignore` (add `node_modules`, `.env*` except `.env.example`)

**Interfaces:**
- Produces: `todayBounds(now = new Date(), tz = 'America/New_York') -> { start: Date, end: Date, dateKey: 'YYYY-MM-DD' }` (start inclusive, end exclusive, correct across DST); `groupFor(date: Date|null, allDay: boolean, tz?) -> 'morning'|'afternoon'|'evening'|'anytime'`; `formatTime(date: Date, tz?) -> '9:05 AM'`; `TZ = 'America/New_York'`.

- [ ] **Step 0:** Create branch `build-app`. Commit the existing untracked `index.html` and `.gitignore` first on `main` as `Add landing page` (it is what is deployed), then branch.
- [ ] **Step 1: Write the failing tests** in `test/today.test.js`:
  - `todayBounds at 2026-12-05T03:30:00Z is Dec 4 in Eastern`: `dateKey === '2026-12-04'`, `start.toISOString() === '2026-12-04T05:00:00.000Z'`, `end.toISOString() === '2026-12-05T05:00:00.000Z'`.
  - `todayBounds on DST start day is 23 hours`: for `2026-03-08T15:00:00Z`, `end - start === 23 * 3600e3`.
  - `groupFor`: 11:59 Eastern → `morning`; 12:00 → `afternoon`; 16:59 → `afternoon`; 17:00 → `evening`; `groupFor(null, false)` → `anytime`; any date with `allDay: true` → `anytime`.
  - `formatTime(new Date('2026-12-05T14:05:00Z')) === '9:05 AM'`.
- [ ] **Step 2:** Run `node --test` → FAIL (module not found).
- [ ] **Step 3:** Implement `lib/today.js` with `Intl.DateTimeFormat` (`timeZone: tz`, `hourCycle: 'h23'`) to read Eastern parts; find the UTC instant of local midnight by taking the offset from `Intl` (`timeZoneName: 'longOffset'`) for that date. No date library.
- [ ] **Step 4:** `package.json`: `{"name":"daily-briefing-hub","private":true,"type":"module","scripts":{"test":"node --test"},"engines":{"node":">=20"},"dependencies":{"node-ical":"^0.27.7"}}`; run `npm install`. `.env.example` lists every env var from Global Constraints with empty values and a one-line comment saying where each comes from (PROPOSAL.md "Data" table).
- [ ] **Step 5:** Run `npm test` → all pass.
- [ ] **Step 6:** Commit `Add project setup and Eastern-time helpers`.

### Task 2: ICS calendar source (Canvas, Google ×2, Outlook)

**Files:**
- Create: `lib/sources/ics.js`, `test/ics.test.js`, `test/fixtures/*.ics` (hand-written)

**Interfaces:**
- Consumes: `todayBounds`, `groupFor`, `formatTime` (Task 1).
- Produces: `parseIcsForToday(icsText: string, bounds, { source: string, kind: 'event'|'assignment' }) -> Item[]` (sorted by start, all-day first); `fetchIcsSource({ name, url, kind }, bounds, fetchImpl = fetch) -> Promise<SourceResult>`. `url` empty/undefined → `{ configured: false, ok: true, items: [], error: null }`. HTTP error or parse error → `{ configured: true, ok: false, items: [], error: 'HTTP 403' | message }`.

- [ ] **Step 1: Write failing tests** with `bounds = todayBounds(new Date('2026-12-05T15:00:00Z'))` (Saturday Dec 5, Eastern):
  - `timed event today is included with group and time`: `DTSTART;TZID=America/New_York:20261205T140000`, `DTEND…T150000`, `SUMMARY:MCFE client meeting` → one item, `title 'MCFE client meeting'`, `group 'afternoon'`, `time '2:00 PM – 3:00 PM'`, `allDay false`, `kind` = option passed.
  - `UTC event converts to Eastern`: `DTSTART:20261205T030000Z` (Dec 4, 10 PM Eastern) → not included.
  - `all-day event on today's date is included; tomorrow's is not`: `DTSTART;VALUE=DATE:20261205` included with `allDay true`, `group 'anytime'`, `time null`; `20261206` excluded.
  - `23:59 Eastern due time counts as today`: Canvas-style `DTSTART:20261206T045900Z` → included, `group 'evening'`, `time '11:59 PM'` (when DTEND equals DTSTART, time shows one value, not a range).
  - `weekly event expands to today`: `DTSTART;TZID=America/New_York:20261121T090000`, `RRULE:FREQ=WEEKLY` → included at `9:00 AM`.
  - `EXDATE removes today's occurrence`: same rule plus `EXDATE;TZID=America/New_York:20261205T090000` → not included.
  - `moved occurrence uses its new time`: same rule plus a VEVENT with the same UID, `RECURRENCE-ID;TZID=America/New_York:20261205T090000`, `DTSTART…T130000` → exactly one item, at `1:00 PM`.
  - `fetchIcsSource with no url is not configured` and `fetchIcsSource on HTTP 500 reports error` (fake `fetchImpl` returning `{ ok:false, status:500 }`): `error === 'HTTP 500'`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement with `ical.sync.parseICS` from `node-ical`. For events with `rrule`, use `rrule.between(start - 1 day, end + 1 day, true)` then keep instances inside bounds, skipping keys in `exdate` and replacing with `recurrences[key]` when present. Keep duration from the original event. All-day events: compare the event's calendar date (`YYYY-MM-DD` from its date-only value) to `bounds.dateKey`, never its UTC instant.
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit `Add ICS source with recurring events and Eastern dates`.

### Task 3: Todoist and Trello sources

**Files:**
- Create: `lib/sources/todoist.js`, `lib/sources/trello.js`, `test/todoist.test.js`, `test/trello.test.js`

**Interfaces:**
- Consumes: Task 1 helpers.
- Produces: `fetchTodoist(token, bounds, fetchImpl = fetch) -> Promise<SourceResult>` (name `Todoist`, kind `task`); `fetchTrello(key, token, bounds, fetchImpl = fetch) -> Promise<SourceResult>` (name `Trello`, kind `task`). Missing credentials → `configured: false`. Non-2xx → `ok: false, error: 'HTTP <status>'`.

- [ ] **Step 0:** Check Todoist's current API docs (developer.todoist.com). Use the unified API v1 filter endpoint `GET https://api.todoist.com/api/v1/tasks/filter?query=today | overdue` with `Authorization: Bearer <token>`, following `next_cursor` until null. If the docs say otherwise, follow the docs and note the change in the commit message.
- [ ] **Step 1: Write failing tests** with fake `fetchImpl` and `bounds` for Dec 5:
  - `Todoist: dated task due today is anytime`: `{ content:'Read case', due:{ date:'2026-12-05' } }` → `group 'anytime'`, `overdue false`, `time null`.
  - `Todoist: timed task uses its time`: `due:{ date:'2026-12-05', datetime:'2026-12-05T15:00:00Z' }` → `time '10:00 AM'`, `group 'morning'`.
  - `Todoist: overdue task is flagged`: `due.date '2026-12-03'` → `overdue true`, `group 'anytime'`.
  - `Todoist: follows next_cursor` (two pages → items from both); `sends Bearer token` (assert header).
  - `Trello: keeps open cards due today only`: fake response from `GET https://api.trello.com/1/members/me/cards?fields=name,due,dueComplete&filter=open&key=…&token=…` with cards due Dec 5 at 16:00Z (kept, `time '11:00 AM'`), Dec 6 (dropped), Dec 5 with `dueComplete:true` (dropped), `due:null` (dropped).
  - Both: `no credentials → configured false`; `HTTP 401 → ok false, error 'HTTP 401'`.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** Implement. **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit `Add Todoist and Trello sources`.

### Task 4: Gather all sources and build the briefing with the model

**Files:**
- Create: `lib/gather.js`, `lib/model.js`, `lib/prompt.js`, `test/gather.test.js`, `test/model.test.js`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `gatherToday(env, now = new Date(), fetchImpl = fetch, timeoutMs = 8000) -> Promise<{ items: Item[], sources: SourceResult[] }>`: runs all six fetchers in parallel (Canvas kind `assignment`, calendars kind `event`); a fetcher that exceeds `timeoutMs` becomes `{ ok:false, error:'Timed out' }`; assigns ids by prefix; `sources` keeps the order Todoist, Trello, Canvas, Google (personal), Google (business), Outlook, with `items` stripped (only `name, configured, ok, error`).
  - `buildPrompt(question, items, dateKey) -> { instructions: string, input: string }` in `lib/prompt.js`. `input` is JSON of `{ today: dateKey, question, items: [{ id, source, kind, title, time, group, overdue }] }`.
  - `parseModelReply(text, items) -> { offTopic: boolean, note: string, entries: Entry[] }`. Throws `Error('Unreadable model reply')` when no JSON object can be parsed.
  - `rawEntries(items) -> Entry[]`: one Entry per item, unmerged, used for the model-failure fallback.
  - `askModel({ instructions, input }, apiKey, fetchImpl = fetch) -> Promise<string>`: POSTs `{ model, instructions, input }`; returns `data.output_text` if present, else joins every `output[].content[].text`. Non-2xx → throws `Error('Model HTTP <status>')`.

- [ ] **Step 1: Write failing tests:**
  - `gatherToday runs every configured source` (fake fetch routed by URL host) → items from each, ids `td1`, `tr1`, `cv1`…
  - `a source that never resolves is reported failed after the timeout` (`timeoutMs: 50`, fetch for trello returns a never-settling promise) → Trello `{ ok:false, error:'Timed out' }`, other items still present.
  - `unset env vars are not configured` (only `TODOIST_TOKEN` set) → five sources `configured:false`, no fetch calls for them.
  - `parses fenced JSON`: text "```json\n{…}\n```" parses.
  - `drops unknown ids`: entry with `ids:['zz9']` removed; entry with `['cv1','td1']` kept with `sources ['Canvas','Todoist']`, `time` and `group` taken from the first timed item, `overdue` true if any item is overdue.
  - `invalid group falls back to the item's own group`.
  - `entries sort by group order then start time` (morning, afternoon, evening, anytime).
  - `throws on unparseable reply` ("Sorry, I can't help").
  - `askModel reads output_text` and `askModel reads nested output content`.
  - `buildPrompt instructions contain the today-only, off-topic, no-invented-items, merge and flag rules` (assert each key phrase below is present).
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implement. The `instructions` text, exactly:

```
You build Ishan's daily briefing. You get today's date, Ishan's question, and a JSON list of today's items from Todoist, Trello, Canvas, Google Calendar and Outlook. Every item has an id.

Rules:
1. Only answer about today. If the question asks about another day, the week or later, set note to "I only answer about today. Here is today's list." and still return today's entries.
2. If the question is not about Ishan's day (for example a poem, trivia or code), set offTopic to true, set note to "I only answer questions about your day.", and return no entries.
3. Use only the items given. Never add an entry that has no ids, and never invent times, people or places.
4. If two or more items are the same thing (for example the same assignment in Canvas and Todoist), return one entry listing all of their ids.
5. Give each entry the group of its items: morning, afternoon, evening or anytime.
6. If a meeting depends on a task or assignment due earlier today (same course, client or project), set that meeting's flag to a short note such as: Finish "Case memo" (Canvas, due 11:00 AM) before this. Otherwise flag is null.
7. If the question asks for only part of the day (for example only meetings), return only those entries.

Reply with JSON only, no other text, in exactly this shape:
{"offTopic": false, "note": "", "entries": [{"ids": ["cv1"], "title": "Case memo", "group": "morning", "flag": null}]}
```

- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit `Gather sources in parallel and build the briefing from model ids`.

### Task 5: API endpoints

**Files:**
- Create: `lib/auth.js`, `api/login.js`, `api/briefing.js`, `test/api.test.js`

**Interfaces:**
- Consumes: Task 4 (`gatherToday`, `buildPrompt`, `askModel`, `parseModelReply`, `rawEntries`), `todayBounds`.
- Produces (HTTP, both POST JSON; anything else → 405 `{ error:'Use POST' }`):
  - `checkPassword(given, expected) -> boolean`: false if `expected` is unset/empty; compares SHA-256 digests with `crypto.timingSafeEqual`.
  - `POST /api/login` `{ password }` → 200 `{ ok:true }` or 401 `{ error:'Wrong password.' }`.
  - `POST /api/briefing` `{ password, question }` →
    - 401 `{ error:'Wrong password.' }` (checked before any fetch)
    - 400 `{ error:'Type a question or use the default.' }` when `question` is empty after trim, or over 500 characters (`'Keep the question under 500 characters.'`)
    - 200 `{ status:'empty', message:'Nothing due or scheduled today.', sources }` when there are no items (no model call)
    - 200 `{ status:'offtopic', message: note, sources }`
    - 200 `{ status:'ok', note, entries, sources }`
    - 200 `{ status:'model_error', message:"Couldn't build today's briefing. Here is the raw list:", entries: rawEntries(items), sources }` when `askModel` throws, `OPENROUTER_API_KEY` is unset, or `parseModelReply` throws.
  - Handlers take injectable deps for tests: `export function makeBriefingHandler({ gather, ask, env, now })` and `export default makeBriefingHandler({ gather: gatherToday, ask: askModel, env: process.env, now: () => new Date() })`.

- [ ] **Step 1: Write failing tests** (fake `req`/`res` objects with `status().json()` chain), one per response row above, plus: `wrong password never calls gather` (spy) and `empty APP_PASSWORD rejects every password`.
- [ ] **Step 2:** `npm test` → FAIL. **Step 3:** Implement. **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Smoke test locally: create `.env.local` with only `APP_PASSWORD=test`, run `vercel dev --listen 3000` and `curl -s -XPOST localhost:3000/api/briefing -H 'content-type: application/json' -d '{"password":"test","question":"What do I have to do today?"}'` → `status: "empty"` with six sources all `configured:false`. Wrong password → 401. Delete `.env.local` afterwards (it is gitignored either way).
- [ ] **Step 6:** Commit `Add login and briefing endpoints`.

### Task 6: The page — launcher, password gate, Ask, every state

**Files:**
- Modify: `index.html` (replace the landing page content; keep its newspaper look: Georgia body, double rule dateline, orange `#c2410c` accent)
- Create: `css/style.css` (move the inline styles here), `js/links.js`, `js/app.js`

**Interfaces:**
- Consumes: Task 5 HTTP contract.
- Produces: `js/links.js` sets `window.HUB_LINKS = { School: [{ label, url }], Jobs: [...], Creative: [...], Business: [...] }` — the one file Ishan edits to change links. Start with public, non-private links: School: Canvas (`https://babson.instructure.com`), Outlook (`https://outlook.office.com`), Babson Workday (`https://www.myworkday.com/babson`); Jobs: Handshake (`https://babson.joinhandshake.com`), LinkedIn Jobs (`https://www.linkedin.com/jobs/`); Creative: Canva (`https://www.canva.com`), Figma (`https://www.figma.com`); Business: Gmail (`https://mail.google.com`), Trello (`https://trello.com`), Todoist (`https://app.todoist.com`).

Behaviour (every row of the spec's States table):
- **Signed out:** dateline, title, tab bar (School, Jobs, Creative, Business — ARIA `role="tablist"`, arrow keys move between tabs), the selected tab's links (`target="_blank" rel="noopener"`), and a password form. No question box in the DOM.
- **Sign in:** POST `/api/login`. 200 → store in `sessionStorage['hubPassword']`, hide the form, show the question box pre-filled with `What do I have to do today?` and an **Ask** button. 401 → show `Wrong password.`, clear the box. On load, if `sessionStorage` has a password, re-check it with `/api/login` silently. A **Sign out** link clears it.
- **Empty question:** Ask with a blank box shows `Type a question or use the default.` and sends nothing.
- **Loading:** Ask disabled, text `Checking Todoist, Trello, Canvas and calendars…`; a second click does nothing (guard with an in-flight flag, not only `disabled`).
- **Results:** a source banner first, one line per source that is `!ok` (`Couldn't reach {name}. Items from {name} are missing.`) or `!configured` (the two messages from Global Constraints), with one **Try again** button if any source failed. Then `note` if non-empty. Then headings Morning / Afternoon / Evening / Anytime (only non-empty ones), each entry as: time (or "Due today" / "Overdue"), title, source labels as small tags, and `flag` in an accent-coloured line beneath.
- `empty` / `offtopic`: show `message` only. `model_error`: show `message`, the raw entries ungrouped, and **Try again**. A 401 during Ask → sign out and show `Wrong password.`. Network failure → `Couldn't reach the hub. Check your connection and try again.` plus **Try again**.
- All dynamic text set with `textContent`. Layout readable at 360px wide with no sideways scrolling (long titles wrap with `overflow-wrap: anywhere`).

- [ ] **Step 1:** Build the page. **Step 2:** Run `vercel dev` with `.env.local` = `APP_PASSWORD=test` and walk through the manual checks below in a browser (or with Playwright if available), noting each result.
  - M1 private window: tabs + password box, no question box. M2 wrong password → `Wrong password.`, box cleared. M3 right password → question box pre-filled, no list. M4 clear box + Ask → message, no request in the Network tab. M5 Ask → loading text, button disabled, double-click sends one request. M6 no sources set → `Nothing due or scheduled today.` and the six "isn't set up yet" / Outlook lines. M7 temporarily make `gatherToday` return an item titled `<b>bold</b>` → it shows the literal tags. M8 360px width → no sideways scroll. M9 refresh after sign-in → still signed in; Sign out → back to M1.
- [ ] **Step 3:** Remove any temporary test code from M7. Commit `Build the hub page: launcher, password gate and briefing states`.

### Task 7: Docs and preview deploy

**Files:**
- Create: `README.md`
- Modify: `PROPOSAL.md` (only the "What I do not know yet" *Result:* lines, for what the build settled: ICS library = node-ical with recurring-event expansion, time zone handling = Eastern via `Intl`, Trello = `members/me/cards` filtered in code)

- [ ] **Step 1:** `README.md`: one-paragraph description, live link `https://ishan-briefing-hub.vercel.app`, how to run tests (`npm test`) and locally (`vercel dev` with `.env.local`), the env var table (name → where to get it), and how to edit links (`js/links.js`).
- [ ] **Step 2:** `npm test` → all pass. Deploy a **preview** only: `vercel deploy` (no `--prod`). Confirm the preview URL loads the signed-out state.
- [ ] **Step 3:** Commit `Add README and record what the build settled`. Do not push and do not promote to production; report the preview URL.
