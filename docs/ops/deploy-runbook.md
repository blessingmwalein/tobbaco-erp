# Deploy runbook (API on Vercel, database on Neon)

Vercel runs **no database migrations** on deploy. A deploy that needs a new table fails until the migration is applied, so the order matters.

## Every release
1. **Migrate first** (from a machine that has the *direct* Neon connection string — the host WITHOUT `-pooler` — in `apps/api/.env` as `DIRECT_URL`):
   `pnpm --filter @tobacco/api prisma:migrate:deploy`
   Migrations are additive and ordered by name; applying them before the new code is live is safe for the old code.
2. **Deploy** the API and the web app.
3. **Verify:** `GET /api/v1/health` returns `{"status":"ok","db":"up"}`; sign in; open Administration → Audit.

## Pending right now (owner action)
- `20261118000000_document_blobs` — fixes the Flow Disk import 500 on Vercel (file bytes now live in the database).
- `20261125000000_erp_identity_reference` — roles, selling points, seasons, reference data, settings, sequences.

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
| Web: `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_ERP_API_MODULES` | which ERP modules run on the API (`admin,…`); empty = demo mode |

## Secrets
- `apps/api/.env` is git-ignored; `.env.example` holds placeholders only (a test enforces it).
- If a connection string was ever committed or pasted somewhere shared, **rotate the Neon password** and update `DATABASE_URL` / `DIRECT_URL` in `.env` and in Vercel.
- Use a **separate Neon branch** for `TEST_DATABASE_URL`: the integration tests TRUNCATE every table they run against (they refuse to run against the development database).
