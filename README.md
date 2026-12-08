# Daily Briefing Hub

A personal page with tabbed links (School, Jobs, Creative, Business) and a password gate. Once signed in, I click Ask and it pulls today's tasks and events from Todoist, Trello, Canvas and my calendars into one list. Static page plus Vercel Node functions. Nothing is stored.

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

## Change the links

Edit `js/links.js`. Each tab is a list of `{ label, url }` entries.
