# Activity feed

A feed of account activity behind the bell in the top bar, beside the mentions feed. It lets office users see what changed recently without searching records.

The feed is read from the audit log at request time; only each person's choices are stored. Code: `apps/api/src/operations/activity-feed-policy.ts` (types, events, access) and `apps/api/src/operations/activity-feed.ts`.

## Data

Two `User` columns (migration 083):

- `activityFeedHidden`: the notification types the person hides, remembered for each user. Empty by default. SQL allows only the ten types below, each once, and no nulls (`User_activity_feed_hidden_check`).
- `activityFeedSeenAt`: when the person last opened the feed. Null until they do.

Migration guard: `tests/migrations/activity-feed.mjs`.

## Notification types and events

| Type                  | Events (audit actions)                                                                                                                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Clients               | created, archived, unarchived, deleted; a CSV import completed; WhatsApp opened for a client (or for one of their records)                                                                                                           |
| Requests              | created; submitted in the client hub or an online form; booked online; converted                                                                                                                                                     |
| Quotes                | created, sent, sent again for approval, approval recorded or given in the client hub, changes recorded or asked for in the client hub, converted, archived                                                                           |
| Jobs                  | created, deleted                                                                                                                                                                                                                     |
| Visits                | completed (the change to completed only), confirmed by the client; completed with required checklist answers missing ("completed a visit with missing checklist answers on job #n", or "completed an assessment ..." on the request) |
| Invoices              | created, sent or marked as sent, voided; a draft deleted; collection follow-up closed or reopened                                                                                                                                    |
| Payments and deposits | deposit collected, corrected, applied, removed or voided; deposit credit refunded; payment recorded (one invoice or several), refunded                                                                                               |
| Notes                 | added, deleted                                                                                                                                                                                                                       |
| Job costs             | a job dropped below the minimum profit threshold                                                                                                                                                                                     |
| Timesheets            | clocked in, clocked out                                                                                                                                                                                                              |

A payment or deposit made in the client hub appears as a recorded payment or a collected deposit with no name (`who` is null). The separate online payment entries (`payment.online_*`) are not in the feed.

A visit edit records its status every time, so the audit entry carries `completed: true` only where the visit becomes completed: the visit edit route, closing a job with its visits, and batch invoicing. The feed shows only those.

Opening a quote or invoice in the client hub is not recorded, so the feed does not show it.

## Who sees what

- **The feed:** administrators, and office users who may view clients with clients on their menu. Field users get 403 and keep their mentions.
- **Each type:** requests, quotes and invoices follow their areas; jobs and visits need jobs; payments and deposits need invoices; notes need "view all notes" and the area of the note's item; job costs need job costing; timesheets need everyone's timesheets.
- **Amounts:** totals and payment amounts only with Show pricing (the pricing filter also removes them from the response).
- **Isolation:** only the person's company.

## API

- `GET /activity-feed` returns `{types, hidden, seenAt, newCount, items}`.
  - `types`: the types the person may see; `hidden`: the ones they hide.
  - `items`: the latest 100 entries they may see, newest first, less their hidden types.
  - Each item: `{id, at, type, action, who, summary, client, amountCents, visitAt, href, isNew}`. `who` is the team member, the client's name for client hub and online events, or null for system notices and online payments; `summary` follows it ("sent quote #12"); `href` is the record's page, null once it is deleted.
  - `isNew`: after the person last opened the feed (or, before that, after they joined) and done by someone else; `newCount` counts the new items shown.
- `POST /activity-feed/seen` with `{through}` (the time of the newest entry the person was shown) marks entries up to then as seen and returns `{seenAt}`. An entry that arrived after the panel loaded stays new; the marker never moves back or past the newest recorded entry (the marker and the entries share one clock, not the API's clock). The body is required, so an empty post cannot clear entries the person never saw.
- `PUT /activity-feed/settings` with `{hidden}` (each type once) saves the hidden types and returns them.
- Opening the feed and customizing it change only the person's own view and are not written to the activity log.

## Web

The bell in the top bar:

- **For feed users** it opens **Activity** and **Mentions** tabs. Activity is first.
- **New activity** shows as a red dot on the bell (unread mentions keep their count, which takes the dot's place). Opening the Activity tab clears the dot up to the newest entry shown; those entries keep a "New" label until the next check.
- **Entries:** the type ("Quotes · New"), "who did what", then client, amount and a confirmed visit's date, then when. An entry opens its record.
- **Customize:** a "Show in your feed" checklist of the person's types; each change is saved at once.
- **Others** see the mentions feed.

## Not supported

- Seeing entries older than the newest 100.
- A count of new activity on the bell; it shows only a dot.
