# ADR-0007 — API foundation: NestJS modular monolith, Prisma/Neon, secure by default, tenancy in the data layer

- **Status:** Accepted (recorded retroactively — built for the Buyer Portal, 2026-11-12 → 2026-11-17)
- **Date:** 2026-11-25

## Context
`apps/api` was created when the owner opened the backend for the Buyer Portal. The foundation decisions were made in code but never written down; the internal ERP now builds on them.

## Decision
- **One NestJS application** (modular monolith, `modules/<name>/`), Prisma 6 on PostgreSQL (Neon). Serverless entry for Vercel (`vercel.ts`), local entry `main.ts`; both build the app with `createApp()` (`bootstrap.ts`).
- **Secure by default.** A global `AuthGuard` requires a valid access token on every route unless `@Public()`. The principal is **reloaded from the database on every request** (deactivation and role changes apply at once); the JWT carries identity only, never permissions. Staff and buyer principals are separate types; a token of one type can never satisfy the other's decorators.
- **Auth.** argon2id passwords, 15-minute JWT access tokens, opaque rotating refresh tokens with family-reuse detection, lockout after repeated failures, single-use one-time tokens for activation and reset.
- **One error envelope** `{ error: { code, message, details, requestId } }` (`AppError`, `AllExceptionsFilter`); Zod request validation (`ZodValidationPipe`) with schemas shared with the web in `packages/validation`.
- **One transaction per business action, audit row inside it** (`AuditService.record(tx, …)`). `audit_logs` is append-only (database trigger).
- **Tenancy for the Buyer Portal is enforced in the data layer**, not by remembering a `where` clause: `PrismaService.forOrganisation(id)` is a Prisma client extension that scopes every model on an allow-list (`TENANT_MODELS`) and refuses cross-tenant writes. Tenant identity comes only from the principal. **Internal ERP tables are not tenant-scoped** (they belong to the auction floor) and are only reachable through `/erp/**` handlers that require a staff permission.
- **Storage** behind `DocumentsService` with drivers: `local` (development), `database` (default on Vercel, `document_blobs`), `blob` (not implemented).
- **Deployment:** Vercel has a read-only filesystem, a ~4.5 MB request cap (JSON limit 4 MB), a 30 s function limit and no deploy-time migrations: migrations are applied explicitly (`docs/ops/deploy-runbook.md`).

## Consequences
+ A forgotten permission decorator fails closed (401), not open.
+ Tenant leaks are structurally prevented for buyer data.
− The principal lookup adds a database read per request (accepted; one indexed query with two joins).
− Rate limiting uses an in-memory store (per function instance) until a shared store is introduced (Phase 11).
