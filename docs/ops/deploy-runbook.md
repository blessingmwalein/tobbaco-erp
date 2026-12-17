# Deploy runbook (API on Vercel, database on Neon)

Vercel runs **no database migrations** on deploy. A deploy that needs a new table fails until the migration is applied, so the order matters.

## Every release
1. **Migrate first** (from a machine that has the *direct* Neon connection string — the host WITHOUT `-pooler` — in `apps/api/.env` as `DIRECT_URL`):
   `pnpm --filter @tobacco/api prisma:migrate:deploy`
   Migrations are additive and ordered by name; applying them before the new code is live is safe for the old code.
2. **Deploy** the API and the web app.
3. **Verify:** `GET /api/v1/health` returns `{"status":"ok","db":"up"}`; sign in; open Administration → Audit.

## Pending right now (owner action)
Run `pnpm --filter @tobacco/api prisma:migrate:deploy` once: it applies, in order, whatever the live database has not seen. As of 2026-12-16 the repository holds these that were never confirmed on the live Neon database (check with `prisma migrate status` first; the list is the whole tail, an already-applied one is simply skipped):
- Fixes and the internal ERP: `20261118000000_document_blobs`, `20261125000000_erp_identity_reference`, `20261126000000_erp_registers_setup`, `20261127000000_erp_timb_imports`, `20261128000000_erp_receiving`, `20261129000000_erp_tickets_floor`, `20261129000100_erp_ticket_event_link`, `20261130000000_erp_capture_sales`, `20261201000000_erp_deductions`, `20261202000000_erp_payments`, `20261203000000_erp_dispatch`, `20261203000100_erp_dispatch_cancelled_bales`
- Buyer Portal: `20261204000000_buyer_shipment_loading`, `20261205000000_buyer_shortfall`, `20261205010000_buyer_letterhead`, `20261206000000_buyer_decks`, `20261207000000_buyer_blends`, `20261208000000_buyer_cartons`, `20261209000000_buyer_tobacco_component`
- The bell: `20261216000000_erp_notifications` (two tables and two checks; additive)

Then restart the API and sign in again. Operating the system (backups, monitoring, sale-day checklist): [`operations-runbook.md`](operations-runbook.md).

## First install of the internal ERP (production database)
The demo seed refuses production. Use the bootstrap instead (idempotent, never overwrites):

```
pnpm --filter @tobacco/api erp:bootstrap -- --admin-email you@example.com --admin-name "Your Name" --yes
```

It prints which database it targets, creates the system roles, the selling point `EL`, the active season and — only if no active System Administrator exists — the first administrator **without a password**, then prints a one-time activation link **once**. Open the link, choose a password, sign in. With `NODE_ENV=production` it also needs `ALLOW_PRODUCTION_BOOTSTRAP=yes`.

## Environment (Vercel project settings)
| Variable | Notes |
|---|---|
| `DATABASE_URL` | Neon **pooled** string (host contains `-pooler`) |
| `DIRECT_URL` | Neon **direct** string (used by migrations) |
| `JWT_ACCESS_SECRET` | ≥ 32 random characters |
| `WEB_ORIGIN`, `APP_BASE_URL` | the deployed web origin (CORS and the links in activation/reset messages) |
| `STORAGE_DRIVER` | `database` (the default on Vercel) |
| `MAIL_DRIVER` | `outbox` today (SMTP is not implemented — activation/reset links are handed over from Administration → Users) |
| `ERP_BUSINESS_DATE` | **never set in production** (the API refuses to start) |
| API: `ERP_FLOOR_WINDOW_DAYS` (optional, default 3) | how many business days of FINISHED work the floor lists show (unfinished work always shows); raise it only if the floor needs more, it makes every refresh bigger |
| Web: `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_ERP_API_MODULES` | which ERP modules run on the API; empty = demo mode. The whole sale-day chain is `admin,registers,setup,timb,floor` (= `all`); `floor` needs the other four |

## Secrets
- `apps/api/.env` is git-ignored; `.env.example` holds placeholders only (a test enforces it).
- If a connection string was ever committed or pasted somewhere shared, **rotate the Neon password** and update `DATABASE_URL` / `DIRECT_URL` in `.env` and in Vercel.
- Use a **separate Neon branch** for `TEST_DATABASE_URL`: the integration tests TRUNCATE every table they run against (they refuse to run against the development database).
