# Daily Briefing Hub

VEX: a personal daily brief. You sign in with Google; it then pulls today's tasks, events and email from Todoist, Trello, Canvas, my calendars and Gmail and lays them out as one report: a focus task, the day's events, small checkable tasks, an inbox summary, the weather and an evening reflection question. A React + TypeScript front end (Vite, Tailwind CSS v4) plus Vercel Node functions, with accounts and saved state in Postgres (Neon).

Live: https://ishan-briefing-hub.vercel.app

The briefing uses OpenRouter with `deepseek/deepseek-v4.1-flash-1017` (the class key's model).

## Run the tests

    npm install
    npm test

Needs Node 22 or newer. The account and storage tests run against PGlite, an in-process Postgres, so no database or Docker is needed.

## Run locally

    cp .env.example .env
    # fill in the values below
    vercel dev

`npm run build` typechecks and builds the front end into `dist/`.

`vercel dev` reads `.env`. It is gitignored; only `.env.example` is committed.

Locally you need a Postgres `DATABASE_URL` (a Neon branch works) and a Google OAuth client with `http://localhost:3000/api/auth/callback/google` as a redirect URI. The tables are created on the first request; there is no migration step.

## Environment variables

Set these in `.env` locally and in Vercel for the deployed site.

| Name | Where to get it |
|---|---|
| `DATABASE_URL` | Set by Vercel when Neon Postgres is added under Storage |
| `GOOGLE_CLIENT_ID` | Google Cloud Console -> APIs & Services -> Credentials -> OAuth client ID (Web application). Redirect URIs: `<site>/api/auth/callback/google` (sign-in) and `<site>/api/google-connect` (Calendar and Gmail). Enable the Google Calendar API and Gmail API in the same project |
| `GOOGLE_CLIENT_SECRET` | Same OAuth client |
| `BETTER_AUTH_SECRET` | Any long random string, e.g. `openssl rand -base64 32` |
| `BETTER_AUTH_URL` | The site's address, e.g. `https://ishan-briefing-hub.vercel.app` |
| `OWNER_EMAILS` | Comma-separated emails that get the tools below. Everyone else gets an empty brief for now. |
| `TODOIST_CLIENT_ID` | developer.todoist.com/appconsole.html -> your app. Lets people connect their own Todoist. OAuth redirect URL: `<site>/api/todoist-connect` |
| `TODOIST_CLIENT_SECRET` | Same Todoist app |
| `VITE_SUPPORT_EMAIL` | Optional. A contact address shown on /privacy and /terms |
| `BRIEF_DAILY_LIMIT` | Optional. Model calls per person per day (default 10) |
| `OPENROUTER_API_KEY` | OpenRouter key (class key) |
| `TODOIST_TOKEN` | Todoist: Settings -> Integrations -> Developer |
| `TRELLO_KEY` | trello.com/power-ups/admin. Also lets people connect their own Trello: add the site's address under the key's Allowed origins |
| `TRELLO_TOKEN` | trello.com/power-ups/admin |
| `CANVAS_ICS_URL` | Canvas: Calendar -> Calendar Feed |
| `GCAL_PERSONAL_ICS_URL` | Google Calendar settings -> Secret address in iCal format |
| `GCAL_BUSINESS_ICS_URL` | Google Calendar settings -> Secret address in iCal format |
| `OUTLOOK_ICS_URL` | Outlook: Settings -> Calendar -> Shared calendars -> Publish, ICS link |
| `GMAIL_USER` | The Gmail address to read |
| `GMAIL_APP_PASSWORD` | myaccount.google.com/apppasswords (needs 2-Step Verification) |

Anyone can connect their own Todoist, Trello, Google Calendar, Gmail and Google Tasks from the profile page (read-only), and paste their own Canvas calendar feed link (Canvas: Calendar -> Calendar Feed) and one other calendar feed link (Moodle, Blackboard, Brightspace, Apple, a published Outlook calendar, a timetable). The link is checked when saved and stored sealed like a token, since anyone with it can see that person's assignments. Their tokens are stored encrypted in Postgres, with a key derived from `BETTER_AUTH_SECRET`; changing that secret means everyone reconnects. The other tool keys are the owner's: only people in `OWNER_EMAILS` get them. A connected Google Calendar or Gmail is used instead of the owner's calendar link or app password.

Google Calendar, Gmail and Google Tasks use the sign-in Google client with more read-only permissions (`calendar.readonly`, `gmail.readonly`, `tasks.readonly`; enable the Google Tasks API too). The Google app is published (In production) but not verified: anyone can sign in after Google's "unverified app" warning (Advanced, then Go to ...), up to 100 users. Gmail is a restricted permission and may need Google's verification later. If Google access ends, the Sources card says to connect again. Gmail is read through the Gmail API: sender, subject, labels and Gmail's short snippet, never full bodies.

Outlook is optional. If it isn't connected, school meetings are left out.

Gmail is optional too. The hub reads every inbox tab (Primary, Promotions, Social, Updates) from the last 24 hours, up to 50 emails, read-only, and sends only the sender, subject and the first 200 characters of each email to the model. Delete the app password in Google to cut off access at any time.

Weather comes from Open-Meteo (free, no key). The browser asks once for your location; if you decline, it shows New York, NY. Place names come from BigDataCloud's free reverse geocoder. Both calls run in the browser, not on the server.

## Interface

On a person's first sign-in, a short onboarding walks through five steps: your name, connecting tools, choosing a guide, picking a design, and **What do I have to do today?** A "Building your plan" screen then ticks through each source while the brief is gathered. **Skip to my plan** jumps straight there. After that, VEX opens straight to the brief; **Replay the intro** in the menu runs the walkthrough again for a demo.

Each person gets one saved brief per day. At 5:45 AM New York time a morning job (Vercel Schedules, `api/morning.js`, private: no public address) builds it for everyone who used VEX in the last 14 days and has tools, so it's ready when they open VEX. Opening VEX shows the saved copy; only **Refresh brief** builds a new one, and if nothing changed since the saved copy, the model isn't asked again. Model calls are capped per person per day (`BRIEF_DAILY_LIMIT`); past the cap, Refresh shows the raw list.

The onboarding is for demos. Name, guide and design are real settings. The Connect step uses the real Connected tools card; connecting a tool leaves the page and setup resumes at that step.

The front end lives in `src/App.tsx` and `src/index.css`. It has no component or icon libraries: icons are inline SVG and fonts are Manrope, DM Sans and Playfair Display from Google Fonts.

- **Three designs**, switched from the top bar: Focus (warm neutral, violet), Editorial (cream, red-orange, serif, sharp corners) and Night (charcoal, lavender). Each is a set of CSS variables on `html[data-theme]`.
- **Audio brief**: the play button reads the brief aloud with the browser's built-in speech synthesis.
- **Sources** shows a plain reason for any source that failed, such as a calendar link that opens a web page instead of a feed. The same reason is written to the Vercel logs, never with the link or key.
- **To-do list**: today's Todoist and Trello items, overdue first. Tick them off as you go.
- **Projects in progress**: every open card in the first list with "in progress" in its name, on any of your Trello boards, with due date, labels, checklist progress and the start of the description. Set `TRELLO_PROJECT_BOARD` or `TRELLO_PROJECT_LIST` to point it at a different board or list.
- **School**: every Canvas assignment due in the next two weeks, from your Canvas calendar feed link (or the owner's `CANVAS_ICS_URL`).
- **Today's rhythm**: meetings from your connected Google Calendar (or the owner's `GCAL_PERSONAL_ICS_URL` and `OUTLOOK_ICS_URL` links).
- **Important emails**: two inbox cards, Gmail and School (mail sent to any `.edu`, `.ac.xx` or `.edu.xx` address, usually forwarded from a school account). Click one to see its mail in four cards: Action items, Job alerts, Finance, and Spam and irrelevant (folded). Action items are only emails whose wording asks you to do something. LinkedIn and JobRight always go to Job alerts. The model sorts Primary and Updates mail; Gmail's Promotions, Social and Forums tabs go straight to spam without being sent to the model. Outlook mail shows up when Babson mail is forwarded to the Gmail account: anything sent to a babson.edu address counts as Outlook.
- **Your guide**: pick one of 12 pixel avatars (in `public/avatars/`). Each one reads the same day differently, for example Scarlet points at emails that need a reply and Grub at overdue work.
- Bookmarked items show under **Saved for today**.
- **Brief layout** (Settings): By topic (default, a heading per section), By time of day (morning, afternoon, evening, with meetings, tasks and today's deadlines in order), or Top three (the three things to do first, everything else folded). Only the brief column changes. Like the guide, it can be changed once a week after setup (server-enforced, `layoutChangedAt`).
- **Your guide** is free to pick during setup, then can be changed once a week (the server enforces it). **Design** (Focus, Editorial, Night) is in Settings.
- **Privacy Policy** (`/privacy`) and **Terms** (`/terms`): public pages, linked from sign-in and the profile. Keep them in step with what the code collects.
- **Past briefs** (menu): the last 30 days of saved briefs, with what you ticked off each day.
- **Profile**: click your guide (bottom left) or **Profile** in the menu. Shows your Google name, email and photo, when you joined, **Connected tools** (connect or disconnect Canvas, Google Calendar, Gmail, Google Tasks, Todoist, Trello and another calendar link; the same card is the Connect step of the first-time setup), and **Delete account**, new briefs used today, your preferences, and the devices you're signed in on, with **Sign out of other devices**.

Theme, name, guide, ticks and saved items are saved to your account, so they follow you between devices. Ticks and saves are kept for 60 days. The day's brief is saved too, including its email summary and the sender and subject of each listed email; email bodies are never stored. Briefs are kept for 60 days; the morning job deletes older ones. The first time you sign in, settings already in this browser from before accounts are copied to your account and then removed from the browser.
