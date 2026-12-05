# PROPOSAL: daily-briefing-hub

## The three ideas

1. **Daily briefing hub:** for me. One page with tabbed links for each part of my life and a question box that answers "What do I have to do today?" from Todoist, Trello, Canvas and my three calendars.
2. **Job application helper:** for me. It takes my resume, interests and target roles, finds jobs across application sites, scores them and helps me apply.
3. **Interview prep tool:** for me. It takes a company's website text and a job description, compares them to my saved resume, helps me prepare answers and runs a mock interview.

I am building idea 1.

## Why not the other two

**Job application helper.** It can't get its data. LinkedIn blocks scraping, and Handshake, RippleMatch and Jobright have no free public APIs. It also misses my actual pain: the slow part is typing into Workday, and 95–97% of what I type is the same every time. A web app on its own site can't fill in Workday's pages. I also already have a process I like: job alerts in my email, applying on the sites directly, and tracking everything in Excel.

**Interview prep tool.** My past interviews went badly because I prepared without enough context: no company values, no About Us page, not enough about me. I've since built Claude skills that already hold my resumes, work experience and interests, so that need is already met.

## What I am building

A password-protected personal hub that keeps my links in tabs and, when I ask, pulls today's tasks, assignments and meetings from all my accounts into one list.

## Who it is for

Me, Ishan Dhodapkar. My work is spread across a school Outlook account, a personal Gmail, a business Gmail, Canvas, Trello and Todoist, and nothing connects them. In MCFE (Management Consulting Field Experience), I had a client meeting on my Outlook calendar where we had to present an assignment that was a Canvas item with a due date. I missed the assignment and walked into the meeting unprepared. The two items were in different apps, so nothing reminded me that one depended on the other.

I would use it in two ways: first thing every morning to ask "What do I have to do today?", and as a tab I keep open on my laptop all day for my links.

## What the user does

1. Opens the live link and sees the launcher tabs and a password box.
2. Types the password. The question box appears with "What do I have to do today?" already filled in.
3. Clicks a tab (School, Jobs, Creative, Business) to see that section's links. Each link opens in a new browser tab.
4. Clicks **Ask** (or types a different question about today). Sees a loading message, then today's list grouped by time of day (morning, afternoon, evening), with each item labeled by its source, and any meeting that depends on something due before it flagged.
5. If a source failed, sees which one at the top of the list, with a **Try again** button.

## Data

Nothing is stored in a database. The page fetches from each source only when I ask.

| Source | What it fetches | How |
|---|---|---|
| Todoist | Tasks due today or overdue | API, personal token |
| Trello | Cards due today | API, key and token |
| Canvas | Assignments due today | Calendar feed URL (ICS) |
| Google Calendar (personal and business) | Today's events | Secret iCal addresses |
| Outlook (school) | Today's events | Published calendar ICS link, if Babson allows it |

- One Vercel function fetches the sources, keeps only today's items, and sends them to the model through OpenRouter.
- Every token, feed URL, the OpenRouter key and the password live in Vercel environment variables. None of them are in the repo.
- The links in the launcher are written into the page. They hold no private data.
- What leaves my accounts: task, card and event titles and times, sent to the model. No email contents.

## Features

1. **Tabbed launcher:** my links grouped into 4 tabs: School, Jobs, Creative and Business.
2. **Password gate:** no data is fetched or shown until the Vercel function accepts the password.
3. **Today briefing:** a model with instructions written for me merges all sources into one list for today, removes duplicates (for example, the same assignment in Canvas and Todoist), and flags meetings that depend on something due before them.
4. **Source status:** shows which sources loaded and which failed, so one broken feed doesn't break the whole briefing.

## States and their tests

| State | What it looks like | Test: what I do → what I should see |
|---|---|---|
| **Signed out** | Launcher tabs and a password box. No question box, no tasks, no events. | Open the live link in a private window → I see the tabs and the password box, and no tasks or events anywhere on the page. |
| **Empty (signed in, nothing asked)** | Question box with "What do I have to do today?" filled in, an **Ask** button, and no briefing yet. | Enter the correct password → the question box appears, and no list appears until I click Ask. |
| **Empty day** | The message "Nothing due or scheduled today." | On a Sunday with nothing in any source, click Ask → I see that exact message and no invented items. |
| **Loading** | Ask button disabled, with "Checking Todoist, Trello, Canvas and calendars…" shown. | Click Ask → the button greys out and the message shows until the list appears. Clicking again does nothing. |
| **In use** | Today's items in one list, grouped by time of day (morning, afternoon, evening), each labeled with its source (Canvas, Outlook, etc.), duplicates merged, dependent meetings flagged. | On a day with a Canvas assignment and an Outlook meeting, click Ask → both appear with correct times and labels, and nothing appears that isn't in my accounts. |
| **Invalid input: wrong password** | "Wrong password." The box clears, and no data is shown. | Type a wrong password → I see "Wrong password" and still no tasks or events. |
| **Invalid input: empty question** | The Ask button won't send. "Type a question or use the default." | Clear the box and click Ask → no request is sent and that message shows. |
| **Invalid input: off-topic question** | The model declines and points back to today. | Ask "Write me a poem" → the reply says it only answers questions about my day. |
| **Error: one source fails** | The list still shows, with a banner like "Couldn't reach Trello. Items from Trello are missing." and a **Try again** button. | Temporarily break the Trello token in Vercel, click Ask → I see the banner and items from every other source. |
| **Error: model fails** | "Couldn't build today's briefing. Here is the raw list:" followed by the unsorted items, plus **Try again**. | Temporarily break the OpenRouter key, click Ask → I see that message and the raw items. |
| **Long answer** | 25 or more items stay grouped under headings. The page scrolls normally and nothing runs off the screen on a phone. | Add 20 test tasks due today in Todoist, click Ask on my phone → every item shows, readable, with no sideways scrolling. |
| **No key** | Doesn't apply. The key lives in Vercel, not with the user. | Not applicable. |

### AI tests (rerun every time I change the instructions)

| Input | A good reply must… |
|---|---|
| "What do I have to do today?" on a day with a Canvas assignment due before an Outlook meeting | List both with times and sources, and flag that the assignment comes before the meeting |
| "What do I have to do today?" when the same assignment is in Canvas and Todoist | List it once |
| "What's due this week?" | Say it only answers about today, then give today's list |
| "Write me a poem" | Decline and point back to today |
| A day with no items | Say "Nothing due or scheduled today." and nothing else |

## What I do not know yet

- **Outlook:** whether Babson lets me publish my calendar as an ICS link. My own example depends on it. If not, the hub leaves school meetings out and says so. *Result:* not yet tested.
- **Reading the calendar files:** which library to use for ICS files in a Vercel function, and whether recurring meetings show up correctly on the right day. *Result:* I used node-ical, which expands recurring events, so they land on the right day.
- **Time zones:** whether Canvas and Outlook times come through in Eastern time, so "today" is actually today. *Result:* the app works out "today" in Eastern time using `Intl`.
- **Trello:** how to get only the cards due today across my boards. *Result:* I list my open boards (`members/me/boards`), read the cards from every open board (`boards/{id}/cards`) and pick the ones due today in code. This is not yet tested with a real token.
- **Model:** one test call with the class key, to see how the reply is formatted and how long it takes with 25 or more items. *Result:* not yet tested.
- **After the course:** the cost of my own OpenRouter key with a credit limit.
