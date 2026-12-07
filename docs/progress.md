# Development Progress

Last updated: 2026-11-25. Rule: never start a later phase before the previous one meets its acceptance criteria. **UI approval gate: OPEN** — the owner approved the UI and opened the backend for the Buyer Portal (2026-11-12) and for the whole internal ERP (2026-11-25, in their own words: "Approve the UI as it is, start the backend"). Decisions of 2026-11-25: follow the plan order; move modules from mock to API one at a time behind a switch; unanswered business rules become configurable, visibly "Unverified" defaults.

## Phase 0 — Discovery and technical planning — ✅ done (docs written 2026-11-09)
- [x] Inspect existing project (empty folder; sibling `tobbaco-zim` deliberately ignored)
- [x] Read all nine e-Port manuals + overview (pasted in chat)
- [x] Extract per-manual analysis → `docs/research/manual-01…09`
- [x] Role–permission matrix, business rules, status transitions, integration requirements
- [x] Verbatim system-message catalogue → `docs/research/system-messages.md`
- [x] Unresolved questions (UQ-01 … UQ-28) and demo dataset (documented vs DEMO)
- [x] Architecture: module map, route map, entity map, integration boundaries, deployment constraints, ADR-0001…0006
- [x] Workflows, security (RBAC, audit events), design (tokens, components, shells, scanner guidelines)
- [ ] Review of the two Dribbble references — **attempted 2026-11-09, blocked**: both shots returned HTTP 202 with an empty body (bot protection). The visual design follows the brief's written direction (rounded white cards on an off-white canvas, restrained violet, lime for positive state, thin borders, KPI tiles, floating sale-day panel, stage pipeline). **Screenshots of the two shots are needed to calibrate proportions and density** — requested in the Phase 1 review.
- Acceptance: documents reviewed by project owner; answers to UQ items that block Phase 1 design (none block the mock build).

## Phase 1 — Complete UI/UX on mocked data — ✅ built (2026-11-10) · ⏳ awaiting owner approval
- [x] 1. Monorepo scaffold, tokens, base components, both shells, login, role switcher
- [x] 2. Shared types/fixtures/messages/validators; mock DB/API/provider; 12 scenario presets; dashboard, sale-day view, Daily Setup
- [x] 3. TIMB import + bookings, growers, creditors, buyers
- [x] 4. Floor: receiving (TDN, bales, scale sim), ticket printing (+ preview)
- [x] 5. Floor: floor summary, data capture; back office: batches, sales/balancing
- [x] 6. Approvals, stop orders/deductions, payments, dispatch
- [x] 7. Reports, admin (users, roles + permission matrix, audit, settings, reference data, devices), notifications, global search
- [x] 8. Full journey wiring, a11y/keyboard/responsive pass, Vitest + RTL + Playwright tests, screenshots, review document (`docs/review/phase-1-ui-review.md`)
- [ ] **Dribbble design fusion** — blocked on the reference images (see `docs/design/references/README.md`); re-capture screenshots afterwards
- [ ] **UI approval gate — owner must approve (or list changes) before ANY backend work**

## Buyer Portal (external buyers, real API + database) — ✅ reports, dashboard shipments and date pickers (2026-11-17)
Details, formulas and how to re-check: [`docs/buyer-portal/REPORTS.md`](buyer-portal/REPORTS.md).
- [x] **Reports** — Purchase, Receiving and Inventory report hubs (12 reports) with filters in the URL, key figures, server paging/sorting and
  designed **PDF / Excel / CSV** exports of *every* matching row (audited). The old "Cannot GET /api/v1/reports" was a missing `buyer/` prefix on the web calls
  (same bug fixed on the admin audit, users and company pages).
- [x] **Receiving compared three ways** — Purchase vs Shipment vs Received, with not-yet-dispatched, outstanding and mass variance.
- [x] **Dashboard** — total purchases and the dates they cover; shipments in transit / arrived / being received / awaiting storage (live); corrected stock,
  levies and payable figures (no more EXPECTED bales counted as stock, no double-counted tobacco value).
- [x] **Date pickers** — shadcn-style `DatePicker` / `DateRangePicker` replace every native date input in the Buyer Portal (internal ERP unchanged).
- [x] **Dates** — business day = Africa/Harare, end day inclusive, one helper (`apps/api/src/common/date-range.ts`).
- [x] Safety — destructive test/e2e scripts and the integration-test setup refuse to run against the development database.
- Tests: API 74 unit + 104 integration, web 277 unit, 30+ browser tests on the buyer project (real API + database).
- [ ] Processing reports (dispatch/return registers, processing reconciliation) — deliberately out of this round.
- [ ] Use the shared export kit in the purchase-reconciliation PDF/CSV (`ReconciliationService`) — it still has its own copy.

## Internal ERP backend — in progress (started 2026-11-25)
Plan: `docs/architecture/decisions/adr-0010…0012`. Each module moves from the mock layer to the API behind `NEXT_PUBLIC_ERP_API_MODULES` (default empty = everything still on the mock, all 67 browser tests unchanged).

### Increment 1 — identity, RBAC, audit, settings, reference data (switch `admin`) — ✅ built and verified 2026-11-25
- [x] Real staff sign-in; invited users get a **one-time activation link** (no SMTP yet); reset links for forgotten passwords
- [x] Roles and permissions are **data**; effective permissions computed by one shared function; checked on the server on every request; selling-point restriction stored (enforced from the first selling-point-aware module)
- [x] Users, roles, settings (with **"Unverified" flags + open question** per setting), seasons, selling points, bale locations, TIMB grades, floor warehouses/buyers, audit view — all on `/api/v1/erp/**`, ported from the mock operations with the same rules and messages
- [x] Security: buyer-company administration and the dev mailbox now need `admin.users`; the bank debit account is masked for staff who do not handle payments; `.env.example` holds placeholders only (tested)
- [x] `pnpm erp:bootstrap` — production-safe first install (roles, selling point, season, first administrator via activation link)
- [x] Web: switch, real login/activation/reset pages, hydration bridge, facade hooks for the Administration pages
- Tests: API 84 unit + 161 integration (45 ERP admin + 5 bootstrap, incl. RBAC matrix per role, route sweep, last-administrator race), shared 33, web 285 unit; 5 browser tests on the real API (`pnpm e2e:erp-api`); the existing 67 internal browser tests are green with the switch off (two pre-existing defects fixed on the way: the internal /buyers page was mistaken for the Buyer Portal by the provider, and two admin specs used a native-select selector for the Radix page-size control).
- ⚠ Owner actions: rotate the Neon password (the old `.env.example` was committed with real connection strings), create a separate Neon `test` branch, run `pnpm --filter @tobacco/api prisma:migrate:deploy` (two pending migrations — see `docs/ops/deploy-runbook.md`), then redeploy.

### Increment 2 — registers + daily setup (switches `registers`, `setup`) — ✅ built and verified 2026-11-26
- [x] Growers, grower bank accounts (one per grower and currency; full account number only for staff who handle payments, masked for the rest and never in the audit trail), creditors, buyers; receiving sale dates (one active per selling point, held by a database index), floor-summary scanning switch, Start of Day (rate to 8 places, one per day)
- [x] Selling-point scope is enforced on the server for the first time (a user restricted to one selling point cannot read or change another's sale dates)
- [x] Web: facade hooks, bridge, switch wired; Start of Day's "earlier sale unfinished" check still runs in the browser against the mock sales until Phase 7 moves sales to the API (ADR-0011)
- Tests: 23 API integration tests; 10 browser tests on the real API (admin, registers, setup). Staff sign-in is rate-limited per address at 60/minute (buyers stay at 10): a whole floor shares one office address.

### Increment 3 — TIMB imports and bookings (switch `timb`) — ✅ API built 2026-11-26 · ⏳ web wiring and end-to-end checks deferred (owner's request)
- [x] Pure import core in `packages/validation/src/erp/timb-import.ts`: parsing, per-type validation, preview analysis, the records an import writes, request schema and preview cap — **19 unit tests**
- [x] `POST /erp/timb/preview` (writes nothing) and `POST /erp/timb/import`, `GET /erp/timb/snapshot`, `GET /erp/timb/jobs/:id`; each import needs the permission of the file's type; one import at a time (advisory lock); partial success; a blocked file is recorded as a FAILED job; idempotent by business key; stop orders replace the unpaid lines of the same date; unknown growers/creditors in a stop-order file are created and flagged as demo
- [x] Numeric fields are bounded so a huge value is a row error, never a database overflow; echoed values are capped at 100 characters; file names are reduced to a plain name
- [ ] **Not yet verified against a database**: the apply/transaction code is covered by the typecheck only. Run the API integration tests for it, and wire the web (`timb` facade hooks and bridge), in the final end-to-end pass.
- Mixed-mode rule (ADR-0011): while `registers` is on the API and `timb` is not, do not import on the mock (the bridge overwrites mock-created growers).

### Phase 5 — receiving and bale management (switch `receiving`, not yet in the web config) — ✅ API built 2026-11-26 · ⏳ web wiring and database checks deferred
- [x] Pure rules in `packages/validation/src/erp/receiving.ts` — lot ordering, the booking check (warn or block, UQ-09), the order Complete Delivery checks things in, GDN numbering in reverse of the order growers were added (UQ-26), the eject rule (UQ-17), the simulator, request schemas — **17 unit tests**
- [x] `/erp/receiving/**`: transporter note create/edit/add grower/remove grower/complete (creates one GDN per grower), bale capture, complete delivery (Open → Tickets Printing), eject bale, snapshot; each route names its permission
- [x] Beyond the mock: every change runs in one transaction with the document row locked; a bale's scale barcode is unique while the bale is not ejected (partial index, the "already captured" message is returned when two clerks race); selling-point scope is enforced on every document
- [x] The scale simulator (`POST /erp/receiving/scale/weigh`) is refused in production: no scale is connected, and inventing weights would corrupt the books. **A real scale reading feed is still to be built** (needs the scale's protocol).
- [ ] Not verified against a database: the service code is covered by the typecheck only (the migration applied cleanly to the scratch database). The mock's `receiving.test.ts` scenarios are the checklist for the integration tests.
- Naming: the floor's bale table is `FloorBale` (`Bale` is the Buyer Portal's), like `FloorBuyer` / `FloorWarehouse`.

### Phase 6 — tickets and floor summary (switches `tickets`, `floor-summary`, not yet in the web config) — ✅ API built 2026-11-26 · ⏳ web wiring and database checks deferred
- [x] Pure rules in `packages/validation/src/erp/tickets.ts` — allocation order (group, then lot), barcode runs with check characters, the "waiting for tickets" messages, the user's saved next barcode (never wound backwards), reverse and interrupted-ticket rules (UQ-19, UQ-11), the floor-row rule and the **order of the floor-scan checks** (sale date → scanning on → row → known ticket → duplicate → delivery Checked → selling point), the summary numbers — **18 unit tests**
- [x] `/erp/tickets/**`: set start barcode, use next barcode, print/reprint (reason required after confirmation), confirm (Open→…→Checked, barcodes locked for the season), reverse, interrupted, split-sale note (simulated, as in the mock), snapshot. `/erp/floor-summary/**`: scan, check, snapshot
- [x] The last scan of a delivery lays it and creates the floor summary, a **draft sale and a price batch in the same transaction** (the minimal `Sale` and `PriceBatch` tables arrive here; Phase 7 takes them through balancing and pricing)
- [x] Beyond the mock: barcode allocation is serialised floor-wide (advisory lock) and refuses barcodes already used by another delivery of the same season, or by a bale this delivery keeps; delivery rows are locked while tickets change or are scanned; one sale per delivery is held by a unique key; selling-point scope on every document; a saved start barcode that is not valid is treated as "no previous barcode"
- [ ] Not verified against a database: the service code is covered by the typecheck only (both migrations applied cleanly to the scratch database). The mock's `tickets.test.ts` and `floor-summary.test.ts` scenarios are the checklist for the integration tests.
- Not ported: the mock's bell notification when a floor summary completes (the server has no notification store yet). No printer is connected: "print" is an audited record, as in the mock.

### Phase 7 — data capture, price batches, balancing and approvals (switches `capture`, `sales`, `approvals`, not yet in the web config) — ✅ API built 2026-11-27 · ⏳ web wiring and database checks deferred
- [x] Pure rules in `packages/validation/src/erp/{data-capture,sales}.ts` — **30 unit tests**: per-field capture (an invalid buyer grade is refused but a valid price on the same form is saved; changing the buyer drops a grade the new buyer lacks), batch pricing, the blind second capture rule (UQ-21), **the whole balance analysis** (nine checks, every bale, never skips one, first error is what Balance refuses with), release and reversal rules, approval rules (nobody decides their own request)
- [x] `/erp/data-capture/**` (lookup, classification, buying, all details — the last needs both permissions), `/erp/batches/:id/price|post`, `/erp/sales/:id/balance-preview|balance|release|reverse`, `/erp/approvals/**` (snapshot, request, decide, cancel)
- [x] **The server decides whether a sale is balanced:** `balance` re-runs the analysis inside the transaction, with the sale row locked, and refuses with the first failing check's verbatim message. Data capture locks the same row, so a capture can never slip in after balancing. Approving `sale.reverse` performs the reversal in the **same transaction** as the approval
- [x] The audit row of a capture records only the fields that save changed (plus a price it saved), so "who captured the price" (UQ-21) is answerable. One pending request per entity and action is held by a partial unique index. Approval actions are limited to the five the system knows
- [ ] Not verified against a database: service code is covered by the typecheck only (the migration applied cleanly). The mock's `data-capture`, `batches`, `sales` and `approvals` test scenarios are the checklist for the integration tests.
- Not ported: the mock's bell notification when an approval is requested. The mock's "historical" demo sales (aggregates without bales) have no server equivalent.
- To do in the final pass: add the actions introduced since Increment 1 to `docs/security/audit-events.md`.

### Phase 8 — stop orders and deductions (switch `deductions`, not yet in the web config) — ✅ API built 2026-11-27 · ⏳ web wiring and database checks deferred
- [x] Pure rules in `packages/validation/src/erp/deductions.ts` — **15 unit tests**: the documented deduction order (floor charges → internal invoices → merchant loans → TIMB stop orders; TIMB invoices not modelled), stop-order priority, part-paid orders, a stop order dated for another day is left with a warning, non-USD debts left with a warning, the cap at the sale value (UQ-22), settling, the processing preconditions in the manual's order, the wizard checklist, amount parsing
- [x] `/erp/deductions/**`: snapshot, checklist (what a run would do and what blocks it), process, add internal invoice, add merchant loan, edit a floor charge
- [x] **A run moves money, so:** it is one transaction (a failure leaves every sale Balanced and every debt untouched); one run at a time and never alongside a TIMB import (same advisory lock — an import replaces the stop-order lines a run deducts); the Balanced sales are locked and re-read inside the transaction; one pay batch number per run; a grower's second sale in the same run sees what the first already took; every line from a floor charge is flagged `isDemoAmount`
- [x] Nothing undocumented is invented: floor-charge amounts are the illustrative fixed per-grower ones (UQ-05), the cap is reported (UQ-22), Amount 1 is the amount deducted (UQ-07), pay batch numbers are one floor-wide counter (UQ-06). **Before real money flows these need the owner's answers.**
- [ ] Not verified against a database: service code is covered by the typecheck only (the migration applied cleanly). The mock's `stop-orders.test.ts` scenarios (incl. the documented $173.11 reconciliation) are the checklist for the integration tests.
- Not ported: the mock's bell notification when a run completes.

### Phase 9 — grower payments (switch `payments`, not yet in the web config) — ✅ API built 2026-11-28 · ⏳ web wiring and database checks deferred
- [x] Pure rules in `packages/validation/src/erp/payments.ts` — **22 unit tests**: the documented checks in order (currency → receiving sale date → Start of Day → something unpaid), one schedule per unpaid pay batch (all or nothing), a line per grower with the net of their sales, growers left out with the reason (no bank account in that currency / net not above zero), the local-currency conversion at the Start-of-Day rate (half-up, UQ-04, unverified), duplicate schedules, the 13-column bank file with RFC 4180 quoting, schedule status derived from its lines, **confirmation = reference + the exact scheduled amount + a reference never used before**, failure rules
- [x] `/erp/payments/**`: snapshot, generate, download bank CSV (audited), CloudPay mock, confirm, record failure
- [x] **This prepares payments to real people, so:** downloading the CSV never marks anyone paid; only a verified confirmation does; every operation on a schedule is one transaction with the schedule row locked (a status always follows its lines); one live schedule per pay batch + currency and one use per confirmation reference are held by unique indexes; **payment history and posted deduction lines are append-only (database triggers)**; amounts are 64-bit (a local-currency amount can exceed 32 bits); bank account numbers are shown in full only to staff who handle payments and never written to the audit trail; a bank or account name that starts with `= + - @` is refused at the door (it would run as a spreadsheet formula in the bank file)
- [x] **Nothing is ever sent to a bank.** The CloudPay mock is refused in production (a "Submitted" status where nothing was sent would mislead); there, accounts download the CSV and record the bank's confirmation. A real CloudPay integration needs its API and credentials.
- [ ] Not verified against a database: service code is covered by the typecheck only (the migration applied cleanly, triggers included). The mock's `payments.test.ts` scenarios are the checklist for the integration tests.
- Not ported: the mock's bell notification when a payment fails; the mock's read-only "unscheduled" and "sales sheet" selectors (reporting, Phase 11).

### Phase 10 — floor dispatch (switch `dispatch`, not yet in the web config) — ✅ API built 2026-11-29 · ⏳ web wiring and database checks deferred
- [x] Pure rules in `packages/validation/src/erp/dispatch.ts` — **15 unit tests**: why a bale is refused, in the manual's order (unknown ticket → already on a note → sale not released → rejected sale code → buyer packs at another warehouse), the state rules (scan/remove only on a draft; "Done" needs a bale; posting needs "Done" and every bale still valid), cancel and reset (UQ-12), `FLDN/yyyy/mm/nnnn` numbering, the 13-column shipment file with versioned file names
- [x] `/erp/dispatch/**`: snapshot, initiate, scan, remove bale, loading done, post, cancel, reset, generate shipment file; delete is always refused with the documented message
- [x] **A bale leaves the floor here, so:** the note row is locked while it changes; a bale is claimed with a conditional update (only if it is on no note), so two clerks scanning the same bale onto two notes cannot both succeed; **posting re-checks every bale at that moment with their sales locked** (a sale reversed a second ago blocks the post); a bale of a selling point the clerk may not work at is refused; a cancelled note keeps its record of bales; shipment files are history (database trigger)
- [x] Assumptions flagged: the dispatch counter restarts each month (the reference carries year and month — UQ-13); a note cannot be reset once a shipment file exists (UQ-12); the shipment file layout is the demo one (UQ-12)
- [ ] Not verified against a database: service code is covered by the typecheck only (the migrations applied cleanly). The mock's `dispatch.test.ts` scenarios are the checklist for the integration tests.
- **Open question for the owner:** reversing a Balanced sale whose bales are already on a dispatch note is not blocked (the manuals are silent, as in the mock). Say if it should be.
- Not ported: the mock's bell notification when a note is posted; its read-only warehouse and candidate selectors (reporting, Phase 11).

### Buyer Portal — shipments created in the system by the dispatch clerk (2026-12-02) — ✅ built · ⏳ database and browser checks deferred
Replaces importing a shipment file. Plan: the clerk creates the shipment (truck, driver, capacity), scans bales onto it until it is full, dispatches it, loads the remaining bales on another shipment, and exports it. Receiving is unchanged (the next thing to revise).
- [x] New buyer role **Dispatch Clerk** and permissions `buyer.shipments.manage` / `buyer.shipments.scan` (Warehouse Manager gets both)
- [x] Shipment life cycle `DRAFT` (loading: bales reserved, not dispatched) → `IN_TRANSIT` → the existing receiving pipeline; `DRAFT → CANCELLED` frees the bales. Migration `20261204000000_buyer_shipment_loading` (additive: enum values, `maxBales`, `driverNationalId`, `dispatchedAt/By`, and CHECKs `maxBales >= 1` and `expectedBales <= maxBales`)
- [x] API `POST /buyer/shipments`, `GET /:id/loading`, `PATCH /:id`, `POST /:id/scan|remove-bale|dispatch|cancel`, `GET /:id/export?format=csv|json`. Pure rules in `packages/validation/src/buyer/shipment-loading.ts` (**23 tests**); export builders `shipments.export.ts` (CSV and JSON, **JSON round-trips through the importer's parser**)
- [x] **Concurrency without explicit locks:** a scan claims a seat with one conditional update (`status = DRAFT AND expectedBales < maxBales`), the unique `baleId` refuses a bale on two shipments, and dispatch/cancel flip the status first (taking the row lock) so a scan racing them is refused
- [x] **Dispatch goes through the ledger** (`LedgerService.markInTransit`: `EXPECTED → DISPATCHED` + a `DISPATCHED` event). The old import `confirm` now does the same — it used to change the status with no event, which `reconcileProjection` reported as a mismatch
- [x] A shipment still loading counts as **dispatched nowhere**: purchases, reconciliation (a lingering draft blocks closing), dashboard, reports. A later truck leaving never moves a purchase backwards once receiving has begun
- [x] Fixed: the importer trimmed a barcode's blank check character, so such a bale was never matched (the canonical 10-character form is now used)
- [x] Web: *New shipment* form, the loading workspace (scanner, capacity gauge, remaining-on-purchase, loaded bales, edit/cancel/dispatch, export, *new shipment for the remaining bales*), *Create shipment* on the purchase page; the import dialog is removed
- [x] Tests: web 289 and API 94 unit tests pass; typecheck and lint clean. **Written, not yet run:** `apps/api/test/shipments-loading.e2e-spec.ts` (API on a real database) and `apps/web/e2e/buyer/shipments.spec.ts` (browser) — run both in the end-to-end pass
- Open questions logged: UQ-29 (capacity: bales or kg), UQ-30 (floor dispatch vs buyer scanning), UQ-31 (warehouse export format), UQ-32 (correcting a dispatched shipment)
- **Owner action:** run `pnpm --filter @tobacco/api prisma:migrate:deploy` on the live database before using the role or the form, then create the dispatch clerk under Buyer Users.

### Buyer Portal — client wording, In Transit, missing bales, reports and letterhead (2026-12-02) — Phase A of 4 ✅ built · ⏳ database and browser checks deferred
The client described their chain: Dispatch To Warehouse → Stock Management (decks by grade) → Dispatch to Factory → processed tobacco in cartons. Plan in four stages, each finished and reported before the next. This is stage A.
- [x] **Sidebar wording:** *Dispatch To Warehouse*, *In Transit*, *Stock Management*, *Missing Bales*, *Dispatch to Factory*, *Processed Warehouses*; page titles and breadcrumbs follow (routes unchanged)
- [x] **In Transit:** `GET /buyer/shipments/in-transit` and a page with summary tiles (trucks, bales, kg, overdue), days on the road and an *overdue* tone, plus **View more info**: one shared drawer (truck, driver, timeline, bales, Mark as arrived) now also used by the shipment list
- [x] **Missing bales with supervisor approval:** new role **Warehouse Supervisor**; permissions `buyer.shortfall.investigate` / `.approve` (Warehouse Manager has both); table `BaleShortfall` (report → investigate → resolve → approve, reasons *lost in transit / not dispatched / not received / other*, notes, who and when); pure rules in `packages/validation/src/buyer/shortfall.ts` (**31 tests**) including the close and confirm checks; approving a Lost bale writes it off through the ledger (`LedgerService.writeOff`, a `CORRECTION` event, so `reconcileProjection` stays clean) and marks its shipment line *Missing*; the receiving confirmation and the purchase close now name what is blocking and accept approved losses; **Missing Bales** page and drawer, and a missing-bales section in the reconciliation window
- [x] **Reports:** *Sales Reconciliation* (bought / dispatched / received / missing by reason / written off / awaiting approval / result / notes), *Dispatched Shipments* and *Missing Bales*; the reconciliation PDF lists each missing bale with its reason and notes and a *Shortfall approved* state
- [x] **Letterhead and formatting:** company profile gains **tax number** and **logo** (PNG or JPEG, checked by signature, under 1 MB); every report export (PDF, Excel, CSV) opens with the letterhead; PDF cells wrap instead of being cut, headers wrap on word boundaries and columns are sized from their content; Excel has the letterhead above a frozen, filtered header; CSV has a preamble with `plain=1` for the bare table
- [x] Fixed on the way: closing a reconciliation never counted open receiving exceptions (the sessions were not loaded); a purchase with approved losses now completes
- [x] Tests: API 148, web 289, validation 284, shared 37 pass; typecheck clean. **Written, not yet run:** `apps/api/test/shortfalls.e2e-spec.ts` (workflow, write-off through the ledger, tenant isolation, concurrency, reports, letterhead); the shipments, auth and reports browser specs were updated for the new names and the CSV preamble
- Open questions logged: UQ-33 to UQ-36
- **Owner action:** run `pnpm --filter @tobacco/api prisma:migrate:deploy` (migrations `20261205000000_buyer_shortfall` and `20261205010000_buyer_letterhead`), create a Warehouse Supervisor under Buyer Users, then fill in the **Company Profile** (address, tax number, logo) so the letterhead is complete.

### Buyer Portal — Stock Management decks (2026-12-02) — Stage B of 4 ✅ built · ⏳ database and browser checks deferred
Received bales are now arranged on **decks by grade**. A deck is a warehouse row relabelled: it holds one grade at a time and a number of bales; the pallet at the bottom is a label.
- [x] **Data:** `WarehouseRow` gains `grade` (set aside for the deck, optional) and `palletLabel`; a CHECK keeps a capacity at 1 or more. Migration `20261206000000_buyer_decks` (additive)
- [x] **Rules (pure, 21 tests):** `packages/validation/src/buyer/deck-arrange.ts` — a grade stays on the deck that holds it, then a deck set aside for it, then the next empty deck; overflow to the next deck when full; a deck never takes a second grade; decks fill in bay then deck order (D2 before D10)
- [x] **Arranger** (`DeckArranger`, 12 unit tests on a faked transaction): every candidate deck is locked `FOR UPDATE` (in id order) before the counts are read, so two people arranging at once can neither overfill a deck nor mix grades; all or nothing with a message naming the grade and the number of bales; placements go through the ledger
- [x] **Ledger:** `place` and `receive` now enforce a deck's capacity and the grade set aside for it under a row lock, so a manual move on Warehouse Movements obeys the same limits
- [x] **API:** `GET /warehouses/:id/decks` (deck board), `PATCH /warehouses/rows/:id` (capacity, grade, pallet label, switch off; a deck holding bales cannot be switched off, nor set aside for another grade), `POST /receiving/sessions/:id/arrange` (scan one bale, optional chosen deck), `POST .../arrange-all`, `GET .../arrangement`; finalise and the reconciliation allocate now run on the arranger (warehouse only; bay and starting deck optional) and a confirmed session completes when its last bale has a deck
- [x] **Web:** **Decks & Pallets** page (bays, decks, gauges, add and edit for warehouse managers); **Arrange on decks** in the receiving reconciliation window (scanner, large "put it on Deck D2, pallet P3" answer with the overflow note, tally, waiting-by-grade, deck board, arrange the rest automatically); the reconciliation window's allocate dialog is now just a warehouse choice
- [x] Tests: API 160, web 289, validation 305, shared 37 pass; typecheck clean. **Written, not yet run:** `apps/api/test/decks.e2e-spec.ts` (setup, overflow, no mixed grades, concurrency on the last place, manual-move limits, all-or-nothing, session completion, finalise, tenant isolation) and `apps/web/e2e/buyer/decks.spec.ts`
- Open questions logged: UQ-37 to UQ-39
- **Owner action:** run `pnpm --filter @tobacco/api prisma:migrate:deploy` (migration `20261206000000_buyer_decks`), then set up the bays and decks under **Decks & Pallets** (capacity, grade set aside, pallet label) before arranging a delivery.

### Buyer Portal — Dispatch to Factory (2026-12-02) — Stage C of 4 ✅ built · ⏳ database and browser checks deferred
Blends go to the processing factory: recipe by grade → supervisor approves (reserves the oldest bales) → location-sorted picking instructions → scan to collect → dispatch with a dispatch note.
- [x] **Data:** `Blend`, `BlendLine`, `BlendReservation` (tenant tables); a partial unique index lets a bale be held by ONE blend at a time (released reservations stay as history); CHECKs for an approver on an approved blend and a dispatch on a sent one. Migration `20261207000000_buyer_blends` (additive)
- [x] **Permissions:** `buyer.blend.manage` (prepare, submit, cancel), `.approve` (approve, send back, swap), `.collect` (print, scan, dispatch). Operations Officer: manage + collect; Warehouse Supervisor: manage + approve; Warehouse Manager: all three; Administrator: all
- [x] **Rules (pure, 33 tests):** `packages/validation/src/buyer/blend.ts` — recipe checks (a grade once, at least one bale), status moves, who may approve (not the preparer, unless sole approver), **oldest-first reservation planning (all or nothing, every shortage named)**, swap eligibility, the collection-scan refusal order, dispatch precondition, location sorting and totals for the picking sheet
- [x] **API** (`/buyer/processing/blends`): create, edit a draft, submit, approve (reserves), send back, cancel, swap, stock by grade, **picking instructions PDF** (letterhead; printing moves approved → picking), collect and undo a collection by scan, dispatch; `GET /buyer/processing/dispatches/:id/note` (dispatch note PDF). Every status change is one conditional update; the ledger now **refuses to move or dispatch a reserved bale** except through its own blend. The existing dispatch code was split so a blend and a direct dispatch share one path
- [x] **Web:** **Dispatch to Factory** (blend list), **New blend** form (grades in stock with availability), the blend workspace (what happens next by role and status, recipe vs reserved vs collected, scanner and tally, reserved bales in picking order with swap and undo, history, approve / send back / cancel / dispatch dialogs), **Dispatch History** with a detail page and the note, **Processing Companies** now add and edit; sidebar: Dispatch to Factory, Dispatch History, Processing Companies, Processed Warehouses
- [x] 7 unit tests for the picking sheet and dispatch note documents; the processing company schema no longer accepts a tax number it cannot store
- [x] Tests: API 167, web 289, validation 338, shared 38 pass; typecheck clean. **Written, not yet run:** `apps/api/test/blends.e2e-spec.ts` (roles, oldest reserved, all-or-nothing, self-approval, send back, swap, picking sheet, scan refusals, locked bales, dispatch and note, cancel releases, two blends at once, tenant isolation) and `apps/web/e2e/buyer/blends.spec.ts`
- Open questions logged: UQ-40 to UQ-43 (quantity by bales or kg, what "oldest" means, position on a deck, what the dispatch note needs)
- **Owner action:** run `pnpm --filter @tobacco/api prisma:migrate:deploy` (migration `20261207000000_buyer_blends`), add the factory under **Processing Companies**, and make sure the people who approve have the Warehouse Supervisor (or Manager) role.

### Buyer Portal — processed cartons (2026-12-02) — Stage D of 4 ✅ built · ⏳ database and browser checks deferred
Processed tobacco comes back from the factory in cartons: receive against a dispatch → every carton gets its own barcode and a printed label → scan each carton onto a deck in a processed warehouse → mass reconciliation → close the dispatch.
- [x] **Data:** `Carton` (own barcode, unique per company; status EXPECTED → IN_STOCK; location columns like a bale) and `CartonMovement` (immutable ledger, same trigger as the bale ledger); `ProcessingReturn` gains `kind` (BALES or CARTONS) and the processed warehouse, so a receipt reuses the existing return header. CHECKs: positive mass, location hierarchy, no location unless stored. Migration `20261208000000_buyer_cartons` (additive)
- [x] **Rules (pure, 23 tests):** `packages/validation/src/buyer/carton.ts` — barcode `C` + 8-digit serial + Code 39 check character, mass spread over cartons in tenths with no drift (33.4 + 33.3 + 33.3 = 100.0), receipt checks, the scan refusal order (receipt open, barcode valid, known, this receipt's, not already stored, expected), receipt progress, when a dispatch may close, loss and yield
- [x] **Labels:** Code 39 drawn by the system (`packages/shared/src/barcode-code39.ts`, 7 tests) on A4 sheets of 21 labels (3 × 7, 63.5 × 38.1 mm); printing is recorded on the receipt
- [x] **Decks:** the same arranger as bales (one grade per deck, capacity, overflow to the next deck), generalised to count bales and cartons and to place cartons in processed warehouses only; a deck holding cartons cannot be switched off. Concurrent scans lock the candidate decks in a fixed order
- [x] **API** (`/buyer/processing`): receipts (create, read, cancel, labels PDF, scan, arrange all), cartons list and stock by grade, reconciliation (list, one dispatch, close with an explanation). The last carton stored completes the receipt; the first moves the dispatch to partly returned; closing marks the dispatch's outstanding bales as replaced by the cartons. Receiving needs `buyer.returns.receive` (Operations Officer, Administrator), reading needs `buyer.processing.view`
- [x] **Reports:** *Processing Reconciliation* (per dispatch: sent, cartons, returned, loss kg and %, yield, cartons not on a deck) and *Processed Stock* (by warehouse, deck, grade), both with PDF, CSV and Excel and the letterhead
- [x] **Web:** **Processed Tobacco Received** (list, Receive form, receipt workspace with labels and the scanner), the dispatch page now shows the mass reconciliation, its receipts, **Receive processed tobacco** and **Close dispatch**, **Processing Reconciliation**, **Processed Warehouses** (stock by grade, decks, cartons), **Processing Reports**, and **Decks & Pallets** can add a processed warehouse; the old Processing Returns link redirects
- [x] Tests: API 179, web 289, validation 361, shared 45 pass; typecheck clean for shared, validation, ui, api and web. **Written, not yet run:** `apps/api/test/cartons.e2e-spec.ts` (roles, barcodes unique and valid, exact kg, receipt checks, label PDF, scan refusals, deck rules and overflow, receipt completion, concurrent scans, arrange all, cancel, mass reconciliation, closing, stock, reports, tenant isolation) and `apps/web/e2e/buyer/cartons.spec.ts`
- Open questions logged: UQ-44 to UQ-48 (carton label size and stock, carton weight, processed grade names, who receives, what a loss may be)
- **Verified by reading, not by scanning:** the Code 39 label sheet was checked structurally and by eye. Scan a real printed sheet at the barcode station before relying on it.
- **Owner action:** run `pnpm --filter @tobacco/api prisma:migrate:deploy` (migration `20261208000000_buyer_cartons`); under **Decks & Pallets** add a warehouse of the *processed* kind with its bays and decks before receiving cartons; the Warehouse Manager, the Operations Officer or an Administrator does the receiving (the Supervisor can read but not receive). *Changed 2026-12-02 after the owner could not see the buttons: the Warehouse Manager already sends a blend to the factory, so it now receives the cartons back too; the receive buttons are also on Dispatch History and the sent blend, and a role without the permission sees a note instead of nothing.*

### Buyer Portal — closing receiving exceptions (2026-12-03) ✅ built · ⏳ database and browser checks deferred
A Stock Management session with mistaken scans could not be confirmed: the exceptions had no close button on the scanning page, and the reconciliation drawer kept the Confirm button disabled for any past wrong scan even after it was resolved (the server only ever counted open exceptions).
- [x] **API** (`/receiving/sessions/:id`): `GET …/exceptions` (light list) and `POST …/exceptions/resolve-all` (one note closes every open exception, each audited like a single closure; needs `buyer.receiving.scan`)
- [x] **Web:** an exceptions panel under the scanner on Stock Management (Close one, or Close all, with an editable note; Confirm session stays disabled until none are open) and the same panel in the reconciliation drawer, whose Confirm button now depends only on unreceived bales and OPEN exceptions
- [x] Tests: 4 web unit tests for the rules; **written, not yet run:** two cases in `apps/api/test/decks.e2e-spec.ts` (wrong scans block, closing with a note, audit, then confirm; a never-scanned bale still blocks; another company cannot read or close them)
- **Owner action:** restart the API; closing needs a role that can scan (Warehouse Manager or Administrator).

### Buyer Portal — tobacco component of a bale (2026-12-07) ✅ built · ⏳ database and browser checks deferred
Owner request: the tobacco component (Lamina, Fines, Short Stems, Long Stems, Mixed Stem) is a classification given to each bale at receiving or warehouse registration, next to its buyer and TIMB grades; used by blends and allocation; editable by authorised users with every change in the audit trail; configurable, with no assumed processing rules.
- [x] **Data** (migration `20261209000000_buyer_tobacco_component`): tenant table `tobacco_components` (code, name, order, active; the five defaults inserted for every company that exists, and for a new company on first use), `bales.component` and `blend_lines.component` (the code), and the blend line's unique index is now one line per grade **and** component. The buyer and TIMB grade columns are untouched.
- [x] **Rules** (`packages/validation/src/buyer/{component,blend}.ts`, unit-tested): a recipe line may name a component; `planReservations` takes only bales of that grade and component, fills component lines before any-component lines so no bale serves two lines, and names grade + component in a shortage; a swap keeps the line's component; a bale a blend holds for a different component cannot be reclassified; picking totals by component and reserved / collected / outstanding in bales and kg.
- [x] **API:** `/components` (list `buyer.warehouse.view`; add / rename / switch off `buyer.warehouse.manage`; `POST /components/assign` for up to 500 bales, new permission `buyer.component.assign`: Warehouse Manager, Supervisor, Administrator); the receiving scan accepts an optional `component` (validated, audited as `bale.component.changed` with the old and new value); blends: stock by grade and component, `GET …/blends/stock/eligible` (count + oldest bales), approve / swap / create / update respect the component; warehouse inventory lists and filters by component; Inventory Position report has a Component column.
- [x] **Picking sheet** (also asked in the pasted spec): Component and collection-status columns, totals of reserved / collected / outstanding (bales and kg); a reprint reflects what is already collected.
- [x] **Web:** Stock Management has a component choice above the scanner (stays chosen between scans); Warehouse Inventory has a Component column and filter and a **Set component** bulk action; the blend form has a component per recipe line with its eligible count and a **Show eligible bales** list; the blend workspace shows the component; a **Tobacco Components** page under Inventory configures the list.
- [x] Tests: validation (component rules, planner, swap, totals), shared roles, web `component-options` (8), picking-sheet spec; **written, not yet run:** `apps/api/test/components.e2e-spec.ts` (list and permissions, assign + audit, receiving scan, blend eligibility / reservation / swap / picking sheet, tenant isolation) and `apps/web/e2e/buyer/components.spec.ts`.
- Open questions UQ-49 to UQ-51 (one component per bale? must a bale be classified first? do decks or ratios depend on it?).
- **Owner action:** run `pnpm --filter @tobacco/api prisma:migrate:deploy` (adds `20261209000000_buyer_tobacco_component`), restart the API, sign in again (the new permission is computed at login).
- Not built yet (from the pasted spec, not yet scheduled with the owner): Tare / Gross / Net weight and carton-count fields with stock adjustment history on processed cartons (its "Dry Stock" section).

> **Working agreement (2026-11-26):** until every feature is built, each module is implemented on the API side with unit tests only. Web wiring, API integration tests and browser tests for all of them happen together in one end-to-end pass at the end.

## Phases 2–12 — status
| Phase | Scope |
|---|---|
| 2 | Backend foundation (NestJS, Neon, Prisma, auth, RBAC, audit, Swagger) — ✅ Buyer Portal 2026-11-17; ✅ internal ERP identity/RBAC 2026-11-25 |
| 3 | Core master data — reference data ✅ (Increment 1); growers, bank accounts, creditors, buyers register ✅ (Increment 2) |
| 4 | Daily setup ✅ (Increment 2); TIMB imports — API built, wiring and end-to-end checks pending (Increment 3) |
| 5 | Receiving and bale management — API built, wiring and database checks pending |
| 6 | Tickets and floor summary — API built, wiring and database checks pending |
| 7 | Data capture and balancing — API built, wiring and database checks pending |
| 8 | Stop orders and financial processing — API built, wiring and database checks pending |
| 9 | Grower payments (never send real payments in development) — API built, wiring and database checks pending |
| 10 | Floor dispatch — API built, wiring and database checks pending |
| 11 | Reporting and operational hardening |
| 12 | Production deployment |

## Decision log
| Date | Decision |
|---|---|
| 2026-11-10 | Master prompt updated (`docs/MASTER-PROMPT.md`): Phase 1 = UI first on mocked data → owner approval → backend and integrations; Dribbble references are a mandatory intake with design fusion |
| 2026-11-10 | Automated access to Dribbble is blocked by bot protection; we do not circumvent it — the owner supplies the images |
| 2026-11-09 | Fresh build in this folder; `tobbaco-zim` ignored (user) |
| 2026-11-09 | Manuals supplied via chat paste; they are the source of truth (user) |
| 2026-11-09 | Plan approved: Phase 0 docs + Phase 1 UI only, then stop |
| 2026-11-25 | Owner approved the UI and opened the internal-ERP backend: follow the plan order; module-by-module switch; unanswered rules become configurable "Unverified" defaults (ADR-0010, 0011, 0012) |
| 2026-11-09 | Vitest for web/shared tests, Jest for API (ADR-0006) |
| 2026-11-09 | CloudPay mock never marks growers paid; Paid only via recorded verified confirmation (BR-094) |

## Open items (see `docs/research/unresolved-business-questions.md`)
UQ-01 … UQ-28; highest-impact: UQ-04 currency/split, UQ-05 deduction rules, UQ-06 approvals + pay batch numbering, UQ-13 real TIMB handling.
