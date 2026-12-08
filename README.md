# Daily Briefing Hub

VEX: a personal daily brief behind a password gate. Once signed in, it pulls today's tasks, events and email from Todoist, Trello, Canvas, my calendars and Gmail and lays them out as one report: a focus task, the day's events, small checkable tasks, an inbox summary, the weather and an evening reflection question. A React + TypeScript front end (Vite, Tailwind CSS v4) plus Vercel Node functions. Nothing is stored on the server.

Live: https://ishan-briefing-hub.vercel.app

The briefing uses OpenRouter with `deepseek/deepseek-v4.1-flash-1017` (the class key's model).

## Run the tests

    npm install
    npm test

Needs Node 22 or newer.

## Run locally

    cp .env.example .env
    # fill in the values below
    vercel dev

`npm run build` typechecks and builds the front end into `dist/`.

`vercel dev` reads `.env`. It is gitignored; only `.env.example` is committed.

## Environment variables

Set these in `.env` locally and in Vercel for the deployed site.

| Name | Where to get it |
|---|---|
| `APP_PASSWORD` | Chosen by me |
| `OPENROUTER_API_KEY` | OpenRouter key (class key) |
| `TODOIST_TOKEN` | Todoist: Settings -> Integrations -> Developer |
| `TRELLO_KEY` | trello.com/power-ups/admin |
| `TRELLO_TOKEN` | trello.com/power-ups/admin |
| `CANVAS_ICS_URL` | Canvas: Calendar -> Calendar Feed |
| `GCAL_PERSONAL_ICS_URL` | Google Calendar settings -> Secret address in iCal format |
| `GCAL_BUSINESS_ICS_URL` | Google Calendar settings -> Secret address in iCal format |
| `OUTLOOK_ICS_URL` | Outlook: Settings -> Calendar -> Shared calendars -> Publish, ICS link |
| `GMAIL_USER` | The Gmail address to read |
| `GMAIL_APP_PASSWORD` | myaccount.google.com/apppasswords (needs 2-Step Verification) |

Outlook is optional. If it isn't connected, school meetings are left out.

Gmail is optional too. The hub reads every inbox tab (Primary, Promotions, Social, Updates) from the last 24 hours, up to 50 emails, read-only, and sends only the sender, subject and the first 200 characters of each email to the model. Delete the app password in Google to cut off access at any time.

Weather comes from Open-Meteo (free, no key). The browser asks once for your location; if you decline, it shows Wellesley, MA. Place names come from BigDataCloud's free reverse geocoder. Both calls run in the browser, not on the server.

## Interface

After signing in, a short onboarding walks through five steps: your name, connecting tools, choosing a guide, picking a design, and **What do I have to do today?** A "Building your plan" screen then ticks through each source while the brief is gathered. Nothing is fetched until that button is pressed, and reloading starts the walkthrough again, which keeps a demo on cue. **Skip to my plan** jumps straight there.

The onboarding is for demos. Name, guide and design are real settings. The connector step is for show: every connector with keys in Vercel is read no matter what is clicked there.

The front end lives in `src/App.tsx` and `src/index.css`. It has no component or icon libraries: icons are inline SVG and fonts are Manrope, DM Sans and Playfair Display from Google Fonts.

- **Three designs**, switched from the top bar: Focus (warm neutral, violet), Editorial (cream, red-orange, serif, sharp corners) and Night (charcoal, lavender). Each is a set of CSS variables on `html[data-theme]`.
- **Audio brief**: the play button reads the brief aloud with the browser's built-in speech synthesis.
- **Sources** shows a plain reason for any source that failed, such as a calendar link that opens a web page instead of a feed. The same reason is written to the Vercel logs, never with the link or key.
- **To-do list**: today's Todoist and Trello items, overdue first. Tick them off as you go.
- **Projects in progress**: every open card in the list with "in progress" in its name on the Trello board with "dxdus" in its name, with due date, labels, checklist progress and the start of the description. Set `TRELLO_PROJECT_BOARD` or `TRELLO_PROJECT_LIST` to point it at a different board or list.
- **School**: every Canvas assignment due in the next two weeks, from the calendar feed.
- **Today's rhythm**: meetings from the Gmail calendar (ishandh8@gmail.com, `GCAL_PERSONAL_ICS_URL`) and the Babson calendar (idhodapkar1@babson.edu, `OUTLOOK_ICS_URL`).
- **Important emails**: two inbox cards, Gmail and Outlook. Click one to see its mail in four cards: Action items, Job alerts, Finance, and Spam and irrelevant (folded). Action items are only emails whose wording asks you to do something. LinkedIn and JobRight always go to Job alerts. The model sorts Primary and Updates mail; Gmail's Promotions, Social and Forums tabs go straight to spam without being sent to the model. Outlook mail shows up when Babson mail is forwarded to the Gmail account: anything sent to a babson.edu address counts as Outlook.
- **Your guide**: pick one of 12 pixel avatars (in `public/avatars/`). Each one reads the same day differently, for example Scarlet points at emails that need a reply and Grub at overdue work.
- Bookmarked items show under **Saved for today**.

Theme, name, guide, ticks and saved items stay in this browser only (localStorage), and ticks and saves reset each day. The password is kept in sessionStorage for the tab. No email content is stored.
