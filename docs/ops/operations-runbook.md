# Operations runbook (the internal ERP, on and around a sale day)

For whoever looks after the system: what to check, what to watch, how to get back. Deploying a release is in [`deploy-runbook.md`](deploy-runbook.md). Written 2026-12-16 from what the code does today; the production database is not live yet, so the drills below are to be rehearsed before the first real sale day, not assumed to work.

## Before a sale day
| Check | Where | If it is wrong |
|---|---|---|
| The API is up and the database answers | `GET /api/v1/health` → `{"status":"ok","db":"up"}` | `degraded` / `db: down`: look at the Neon console first (paused, out of connections, wrong password), then the Vercel logs |
| A restore point exists | Neon: create a branch from the production branch, named `pre-sale-<date>` | Do this first; it is the only thing that undoes a bad import or a bad processing run |
| The sale date is created and **active**; floor scanning is switched on only when the floor is ready | Set-up → Sale dates | Floor summary scanning refuses without an active date |
| **Start of Day** is posted with today's exchange rate | Set-up → Start of Day | It cannot be edited once posted (UQ-16, owner to decide); a wrong rate means a restore or a written-up correction, so read it twice |
| Bookings are imported (TIMB), the grower and creditor registers are current | TIMB → Imports | Receiving works without bookings; the grower-delivery report shows unbooked bales |
| Every person has the right role, and only for the floors they work at | Administration → Users | A user with **no** selling point works at every floor; with one or more, only those |
| The stop-order file for the sale dates is imported **before** processing | TIMB → Imports | Processing refuses a sale date without a rate. Without a stop-order file it still runs but deducts no stop orders; the checklist says whether one was found, so look at it |

## During the day
- **Approvals:** the supervisor sees "Approval requested" in the bell; reversal of a Balanced sale waits for a different person to approve.
- **The bell** is per person: what shows is what their role is for (approvals for deciders, payment failures for finance, imports for the TIMB role). Reading one never hides it from a colleague.
- **Dispatch:** a bale can be on one note only; every bale is re-checked at the moment the note is posted, so a sale reversed after its bales were scanned blocks that note's post until the bale comes off.
- **Nothing here sends money.** Downloading the bank file never marks anyone paid; only a recorded bank confirmation does. The CloudPay path is a placeholder and refuses in production.

## End of the day (the order matters)
1. Every sale Balanced and released; no approval pending (processing refuses while one is).
2. **Stop Order Processing** → creates the pay batch and the deduction lines, all in one go, or none of it.
3. Payment schedule per currency → download the bank file → the bank pays outside this system → record the confirmation reference per grower (a reference can be used once).
4. Dispatch notes posted; shipment file generated after posting (a note with a file cannot be reset).
5. Export the day's reports you keep on paper; each export is audited (`report.export`).

## Backups and getting back
- **What is stored where:** everything, including uploaded documents, is in the one Neon Postgres database (`STORAGE_DRIVER=database`). There is no separate file store to back up.
- **Backups are Neon's:** point-in-time restore inside the history window your Neon plan keeps, and branches. Confirm the window in the Neon console and write it here: _______ days. A branch is the cheap way to make a named restore point; make one before a release's migration, before Stop Order Processing, and before the first payment confirmation of a batch.
- **Restore drill (do it once before go-live, then each quarter):** create a branch from a time in the past → point a *scratch* API at it (never the live one) → `prisma migrate status` shows nothing pending → sign in → open last sale day's sales, one pay batch and the audit log → note how long it took. Record the date and time taken at the bottom of this file.
- **What a restore loses:** everything entered after the restore time, including audit entries (the log is append-only inside the database; it cannot be rebuilt from anywhere else). Write down by hand what was done after that time before restoring.
- **Never** run `prisma migrate reset` or an integration test against a database that holds real data: the tests truncate every table, and the test setup refuses the development database for that reason.

## Monitoring
- **Liveness:** poll `GET /api/v1/health` every minute from outside (an uptime service is enough). Alert when it is not `ok` for two checks in a row.
- **Errors:** every error response carries a `requestId`; the same id is in the API's JSON log line for that request. A user reporting "it said something went wrong" is asked for the time and, if they can read it, the id.
- **Sign-in trouble:** an account locks after 5 wrong passwords for 15 minutes (`LOGIN_MAX_FAILURES`, `LOGIN_LOCK_MINUTES`); several locks in a row from one address is worth a look in the audit log (`auth.login-failed`).
- **Request limits:** 300 requests a minute per client in general, tighter on sign-in and password reset. A scanner that hammers a route will see HTTP 429; that is the limiter, not an outage.
- **What nobody is watching yet** (build or buy when real money is live): a disk / connection-count alert on Neon, an alert on a payment line in `FAILED`, a daily "sales Balanced but not Processed" digest.

## When something goes wrong
| Situation | What the system lets you do |
|---|---|
| A bale was scanned onto the wrong dispatch note | Remove it while the note is Draft; after posting, a supervisor resets the note to Draft (not possible once a shipment file exists) |
| A Balanced sale must be undone | Reverse it with a reason; it needs a second person's approval; a Processed sale cannot be reversed here (UQ-06) |
| A payment bounced | Record the failure on the line (reason required), generate the schedule again for the same pay batch (it gets a new reference, `-R2`), the old one stays as history |
| A confirmation was recorded wrongly | Payment history is immutable (the database refuses update and delete) and a confirmed line cannot be confirmed again. No correcting procedure is specified yet: write it up as an open question for the owner rather than editing the database |
| A bad TIMB file was imported | Imports are idempotent by key and report row errors; a wrong *content* is fixed by importing the corrected file; if that is not enough, restore from the pre-sale branch |
| Someone needs access removed now | Administration → Users → deactivate (takes effect on their next request: permissions are re-read from the database on every call) |

## Drill log
| Date | Drill | Time taken | By |
|---|---|---|---|
| | Restore from a Neon branch to a scratch API | | |
