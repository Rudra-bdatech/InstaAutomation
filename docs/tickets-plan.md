# Plan: Support tickets per chat (Flipkart / Amazon / Myntra style, plus AI)

Status: **all decisions agreed, ready to build Phase A**. Nothing has been built yet.

## Goal

When a customer has a real problem (refund, late delivery, broken item), it becomes a **ticket**:
an ID the customer can quote, a status they can check, a teammate who owns it, a 24-hour reply
promise, and a rating at the end. This is how Flipkart, Amazon and Myntra handle support.

We go one level further, because we already have an AI bot and a knowledge base:

- **The bot raises tickets for the customer**, after asking, so nobody fills in a form.
- **Customers see when the team is live** and can check ticket status inside the chat.
- **The team gets AI help:** ticket summaries, similar-ticket alerts, and drafted replies.

Hard rule as always: **$0**. That means Postgres, Redis, the existing Gemini free tier and the
local embedding model.

## What already exists (we build on it)

- **Chats:** `leads` and `messages`, on both the website and Instagram.
- **Conversation status:** Open / Snoozed / Closed, plus Blocked (`app/services/conversations.py`).
- **Bot hand-off:** sets `lead.needs_human` and records an unanswered question.
- **Team accounts:** teammates with Inbox-only access to assigned projects (`team_users`,
  `project_members`).
- **Inbox details panel:** internal notes, editable contact info, tags.
- **Live updates:** per-project Redis channel to the Inbox, and per-visitor socket to the widget.

## Why tickets: the team isn't always online

The chatbot runs on other people's websites around the clock, but teammates are not always in the
Inbox to reply live. Without tickets, the visitor waits, leaves, and the problem is lost. A ticket
keeps the problem safe until a teammate picks it up.

## The customer flow

```
Customer asks ──▶ Bot answers ──▶ "Did this solve your issue?"   [Yes]  [No]
                                        │                          │
                                   Yes: done ✔                No ▼
                                                     Is the team live right now?
                                                      │                    │
                                                   Yes ▼                 No ▼
                                         "Connecting you to our    "Our team is away right now.
                                          team…" (live chat in      Do you want to raise a ticket?"
                                          the Inbox)                   [Yes]          [No]
                                                                         │              │
                                                                         ▼          "No problem.
                                                  "Ticket #TKT-10042 raised. Our      Ask me anything
                                                   team will reply within 24 hours."  else."
```

- **"Did this solve your issue?"** shows as two buttons under bot answers: in the widget, and as
  quick replies on Instagram.
  - It is only asked after an answer to a real question, not after greetings or small talk.
  - The customer can still just type.
- **Bot can't answer at all:** it skips the question and goes straight to the "No" path.
- **The customer decides:** a ticket is only raised when they press "Yes, raise a ticket".
- **"Team is live" shown in the chatbot**, a big trust signal for visitors:
  - widget header shows a green dot and "Team online · replies in a few minutes" when a teammate is
    live
  - otherwise it says "Team away · we reply within 24 hours"
  - this updates live as teammates come and go
- **Who counts as live:**
  1. a teammate has the Inbox open (the Inbox already keeps a live socket per logged-in teammate)
  2. and the time is inside the project's working hours (e.g. Mon–Sat 10am–7pm, set in project
     settings)

  Outside working hours the team shows as away, even if a tab was left open.
- **When a teammate replies to a ticket later:**
  - the reply shows in the widget the next time the visitor opens the site (the same browser keeps
    their chat)
  - on Instagram, it goes as a DM if still inside the 24-hour window
  - email updates come later (Phase D)
- **The health card gains a "solved by bot" rate:** how often customers pressed "Yes".

## How a ticket works

**Where tickets come from**
- The customer presses "Yes, raise a ticket" in the chatbot.
- A teammate clicks "Create ticket" in an Inbox chat, e.g. after a live chat that needs follow-up.

**Ticket ID**
- One running number across all projects, e.g. **#TKT-10042**. Every ticket gets a new, unique ID.
- The **same ID** is shown to the customer in the chatbot and to the team in the Inbox and Tickets
  tab.

**Statuses**

```
Open ──teammate: "waiting on customer"──▶ Pending ──customer replies──▶ Open
Open ──teammate: "Mark resolved"──▶ Resolved ──no reply in 3 days──▶ Closed
                                       │
                                       └── customer replies within 3 days ──▶ Open (reopened)
Customer writes after Closed ──▶ the bot can raise a new ticket (linked to the old one)
```

**Rules**

- **Only teammates can mark a ticket resolved**, from the Inbox or the Tickets tab. Customers
  can't.
- **Auto-close:** 3 days after Resolved, with no reply, the ticket closes.
- **Reply within 24 hours:** every ticket's reply-by time is 24 hours from opening.
  - The customer sees it in the chatbot ("We'll reply within 24 hours").
  - The team sees a countdown in the Inbox, and "Overdue" after 24 hours.
- **One active ticket per chat.** New messages attach to it. A chat can have many tickets over
  time, and the history shows them all.
- **The conversation status follows the ticket:**
  - resolving the ticket closes the chat
  - a new message reopens both the chat and the ticket
- **Categories:** refund, delivery, payment, product issue, account, other.

## Data (one migration: `010_tickets`)

**`tickets`**

| Column | Meaning |
|---|---|
| `id` | Global running number, shown as `#TKT-<id>` (starts at 10001) |
| `project_id`, `subscriber_id` | The project and the chat (composite FK to `leads`) |
| `subject`, `summary` | One-line title (the customer's question) and, in Phase C, an AI summary |
| `category` | refund / delivery / payment / product issue / account / other |
| `status` | open / pending / resolved / closed |
| `assignee_id` | Teammate (nullable = unassigned) |
| `source` | customer (via the bot) / agent |
| `due_at_ms` | Reply-by time: opened + 24 hours |
| `first_response_at_ms`, `resolved_at_ms`, `closed_at_ms` | For reports |
| `contact_email`, `contact_phone`, `video_url` | From the raise-a-ticket form (video link optional) |
| `rating`, `rating_comment` | Customer satisfaction, 1–5 (Phase B) |
| `reopened_count`, `previous_ticket_id`, `created_at_ms`, `updated_at_ms` | |

**Other changes**

- **`ticket_events`:** the timeline and audit trail. Columns: `ticket_id`, `kind` (created, status,
  assigned, category, note, rated, reopened), `actor` (bot, agent:\<id\>, customer, system), `data`
  (JSON), `created_at_ms`.
- **`messages.ticket_id`** (nullable): which ticket a message belongs to.
- **`projects.ticket_settings`** (JSON): working hours and time zone, reply-by hours (24),
  auto-close days (3).

## Phases (each is its own commit, tested, then pushed)

### Phase A: Tickets, the chatbot flow, and "team is live"

**Chatbot (website widget and Instagram)**
- "Did this solve your issue?" Yes / No buttons after bot answers.
- On "No" (or no answer):
  - team live: hand over to live chat
  - team away: "Do you want to raise a ticket?" Yes / No
- On "Yes, raise a ticket": the form asks for email and phone (if missing) and an optional
  video link, then creates the ticket and shows "Ticket #TKT-10042 raised. Our team will
  reply within 24 hours."
- Widget header: a live "Team online" / "Team away" indicator.

**Backend**
- Models and migration.
- **Presence:** track live Inbox sockets per project in Redis, combined with working hours, and
  push online/away changes to open widgets.
- **A `tickets` service:**
  - create
  - attach messages
  - status changes and automation
  - assign, change category
  - timeline events
  - publish live updates to the Inbox
- **Automation:**
  - first teammate reply records the first-response time
  - a customer reply sends a Pending ticket back to Open and reopens a Resolved one
- **Cron every 15 minutes:** close tickets Resolved for 3 days.
- **API** (`/api/tickets`):
  - list with filters (status, assignee, category, overdue, "mine"), plus search by ticket number
    or name
  - detail with timeline
  - create
  - update (status, assignee, category)
  - add note
- Teammates see only their projects' tickets, as the Inbox already works.

**Frontend (team side)**
- New **Tickets** tab: a table with ID, subject, customer, channel, status, assignee, and time left
  or "Overdue". Clicking a ticket opens its chat.
- **Inbox details panel:** a ticket card with the ID, status, a 24-hour countdown, assignee and
  category. It has **Mark resolved** and **Waiting on customer** buttons, "Create ticket" if the
  chat has none, and links to past tickets.
- **Project settings:** working hours.

### Phase B: Customer side

- **Status messages in the chat** when a ticket is resolved or reopened.
- **"Where is my ticket?"** The bot spots a ticket number or a status question and answers from the
  database ("#TKT-10042 is in progress, opened 2 hours ago"). No Gemini call, so it's instant and
  free.
- **Widget "Your tickets" view:** a list with status chips.
- **Rating after Resolved:**
  - widget: 1–5 stars, plus an optional comment
  - Instagram: quick-reply buttons 1–5

### Phase C: AI help for the team (the "one level more")

**Rule: everything works with no API key.** The heavy lifting uses the local AI model the bot
already runs in the worker (the one that searches Knowledge: free, no key, no limits). Gemini is
only an extra: if `GEMINI_API_KEY` is set in Coolify, two things get better by themselves (real
summaries, written replies). Nothing needs rebuilding when a key is added.

#### C1. Ticket reports (no AI, just counting)

A **Ticket reports** card at the top of the Tickets page, with "Last 7 days / Last 30 days" and a
comparison with the period before (same style as the bot health card):

| Number | How it's counted |
|---|---|
| Opened / Resolved | Tickets created / resolved in the period |
| Avg first reply | First teammate reply minus ticket opened (`first_response_at_ms - created_at_ms`) |
| Replied within 24h | Share of tickets whose first reply came before `due_at_ms` |
| Avg time to resolve | `resolved_at_ms - created_at_ms` |
| Avg rating | Average ⭐ and how many ratings |
| By category | Count per category (refund, delivery, …) as small bars |
| By channel | Chatbot vs Instagram |
| Still open | Active tickets right now, and how many are overdue |

- API: `GET /api/tickets/report?days=7` (admin and agents).
- Pure SQL plus Python, so it works in the API without the AI model.

#### C2. Ticket "fingerprint" (the base for C3 and C4)

- Every new ticket gets a meaning fingerprint (an embedding of its subject and first messages) from
  the local model.
- **Where it runs:** the API never loads the model (it's about 400 MB), so a worker job does it:
  - a cron **every minute** picks up tickets without a fingerprint (up to 20 at a time)
  - this also fills in old tickets once, and retries by itself if something fails
  - the ticket gets its category and alert within about a minute of being raised
- Comparing fingerprints later is just numpy maths on the stored numbers, which is fast and fine in
  the API.

#### C3. Automatic category

The same worker job picks a category:
1. **Keywords first** (English and Hinglish), for example:
   - refund: "refund", "money back", "paisa wapas", "return"
   - delivery: "parcel", "courier", "not delivered", "late", "tracking"
   - payment: "payment failed", "UPI", "deducted", "charged twice"
   - product issue: "damaged", "broken", "defective", "wrong item"
   - account: "login", "password", "OTP", "account"
2. **If no keyword matches:** compare the fingerprint with a few example sentences per category,
   and pick the closest only if it's clearly close. Otherwise leave it as "other".
3. **Teammates always win:**
   - the job only changes a ticket that is still "other" and that no teammate has re-categorised
   - the timeline shows "Category set to refund by the bot"
   - one click in the ticket card changes it

#### C4. Similar tickets alert

- **In the ticket card** (Inbox): "⚠ 3 similar tickets in the last 7 days". It opens a list (number,
  subject, status), and clicking one opens that chat.
- **On the Tickets page:** a yellow banner when 3 or more tickets look alike in the last 24 hours,
  e.g. "4 customers reported something like "payment failed" today". This catches a bigger problem
  early, such as a payment gateway that's down.
- **How:**
  - cosine similarity between fingerprints, over the project's tickets from the last 7 days
  - the "alike" threshold starts at about 0.88 and gets tuned on real tickets with the real model
    (the local e5 model scores even unrelated sentences quite high)
- API:
  - `GET /api/tickets/{id}/similar`
  - `GET /api/tickets/trending` (groups from the last 24 hours, for the banner)

#### C5. Suggested reply in the Inbox

- A **"✨ Suggest reply"** button above the reply box, shown when the chat has an active ticket.
- It fills the reply box with a draft the teammate edits and sends. **It never sends by itself.**
- How the draft is made:
  - the customer's question (ticket subject plus their latest message) is searched in Knowledge
    by the worker
  - **No key:** the best matching Q&A answer, only if it really matches (same bar as the bot).
    Shown as "From your Q&A: *How long does delivery take?*"
  - **With a Gemini key:** a short written reply built from the matching knowledge, reusing the
    "Suggest answer" code and its "not covered" safety check
  - **Nothing matches:** "No answer in your Knowledge for this. Add one?", with a link to the
    Knowledge page
- API: `POST /api/tickets/{id}/suggest-reply`, which runs on the worker (like the "Test the bot"
  box) and waits up to 20 seconds.

#### C6. Summary

- **No key:** the ticket card shows **"Customer said first"** and **"Latest from customer"** (their
  first message on this ticket and their latest one), so a teammate understands it in 5 seconds
  without scrolling.
- **With a Gemini key:**
  - the worker job also writes a 1–2 line summary (e.g. "Parcel arrived damaged; wants a
    replacement, has photos") and shows it instead
  - it's refreshed when the customer adds messages to an open ticket
  - if the free limit is hit, it falls back to first and latest message

#### Database (migration `012_ticket_ai`)

New columns on `tickets`:
- `summary` (text, null): only filled in when there's an AI key
- `embedding` (bytes, null): the fingerprint
- `analyzed_at_ms` (null): when the worker last processed the ticket

No new tables.

#### Screens touched

- **Tickets page:** reports card, trending banner.
- **Ticket card (Inbox):** first and latest message (or AI summary), the similar tickets alert,
  and a "bot" tag on an auto-picked category.
- **Inbox reply box:** "✨ Suggest reply" button.

#### Tests

- Reports maths, with known tickets and times.
- Keyword categories, plus "teammate's choice is never overwritten".
- Similar and trending, using a fake embedder with fixed vectors.
- Suggest reply: Q&A match, no match, and the Gemini path.
- Summary: fallback with no key, and with a mocked Gemini.

#### Rollout

- One commit and one push.
- Before pushing: check the threshold locally with the real model, using about 10 sample
  complaints.
- After deploy, the cron fingerprints existing tickets within a few minutes. No manual steps.

### Phase D: Later

- **Email updates** via Gmail SMTP (free).
- A "Report a problem" form in the widget.

## Limits to know

- **Instagram's 24-hour rule.** We can only message an Instagram customer within 24 hours of their
  last message.
  - Later replies or status messages outside that window are skipped, and the timeline shows "not
    sent: outside 24h".
- **Without email (until Phase D),** a website visitor who never comes back won't see the reply.
  That's why the open question below matters.
- **Gemini free tier:** about one call per ticket (Phase C only). If the limit is hit, the ticket is
  still created.
- **No WhatsApp yet.** The design leaves room for it.

## Decisions (agreed)

1. **Ticket ID:** one unique running number (#TKT-10042), the same in the chatbot and the Inbox.
2. **When a ticket opens:** the chatbot asks "Do you want to raise a ticket? Yes / No"; teammates
   can also create one.
3. **Categories:** the default list, nothing to add for now.
4. **Reply-by time:** 24 hours for every ticket, shown in the chatbot and the Inbox.
5. **Resolving:** only teammates can mark a ticket resolved, from the Inbox. It auto-closes 3 days
   after Resolved.
6. **Email updates:** later (Phase D).
8. **Team live:** working hours per project, plus a live "Team online / away" indicator in the
   chatbot.

7. **Contact for tickets** (manager's call): before creating a ticket, the chatbot asks for
   anything it doesn't already have:
   - **email** and **phone number**
   - optionally, a **screen-recording video link** (Loom, Google Drive, YouTube, etc.) showing the
     problem

## The "raise a ticket" form in the chatbot

When the customer presses "Yes, raise a ticket", the chatbot shows a small form inside the chat:

```
┌ Raise a ticket ─────────────────────────────┐
│ Email          [ you@example.com        ]   │  ← skipped if we already have it
│ Phone          [ +91 98xxxxxxx          ]   │  ← skipped if we already have it
│ Video link     [ Loom / Drive / YouTube ]   │  optional
│   "Recorded your screen? Paste the link."   │
│                          [ Raise ticket ]   │
└─────────────────────────────────────────────┘
```

- **Email and phone** are asked before the ticket is created.
  - Fields we already know are not shown, e.g. the website passed the visitor's email.
  - The email is checked for a valid format, and the phone for 10–15 digits, with an optional
    country code.
  - Both are saved on the contact too, so the Inbox shows them and they're never asked again.
- **On Instagram** the bot asks in messages, one at a time ("What's your email?", then "Your phone
  number?", then "Got a screen recording link? Send it, or tap Skip").
- **Video link:**
  - must be an `https://` link
  - the Inbox shows it as a clickable link on the ticket card ("▶ Screen recording")
  - we never download or embed it, so it costs nothing and stays safe

**Data:** `tickets` gains `contact_email`, `contact_phone` and `video_url` (as given at the time of
the ticket).

## Testing (each phase)

- **pytest:**
  - ticket numbers are unique
  - every status transition and reopen rule
  - only teammates can resolve
  - auto-close cron
  - presence plus working hours
  - per-project and per-teammate isolation
  - the Yes/No chatbot flow creating exactly one ticket
- **Browser check:** chatbot flow and "Team online" indicator, Tickets tab, Inbox ticket card, at
  desktop and phone width.
- **Manual run on local, step by step**, before every push.
