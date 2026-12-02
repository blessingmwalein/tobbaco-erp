# ADR-0012 — Internal ERP conventions: integer cents, Harare business day, "Unverified" settings

- **Status:** Accepted
- **Date:** 2026-11-25

## Decision
- **Money** in ERP tables and DTOs is **integer minor units** (`*Cents`), as the mock layer and `packages/shared/src/money.ts` already do; prices are whole US cents per kg; exchange rates are decimal strings with 8 decimal places; conversions and sums use `decimal.js` (precision 40, ROUND_HALF_UP), never floating point. (The Buyer Portal keeps decimal strings — a different bounded context with its own DTOs; the two are not mixed in one table.)
- **Time:** the ERP's "today" is the real **Africa/Harare** business day (UTC+2, no daylight saving). The mock pinned `settings.demoToday`; the server never does — except in development and test, where `ERP_BUSINESS_DATE` makes sale-day scenarios repeatable (the API refuses to start in production with it set). Timestamps on the wire are ISO instants and are displayed in Harare time.
- **Floor-wide counters** (TDN, GDN, sale reference, pay batch, FLDN) come from `erp_sequences`, allocated by a single `INSERT … ON CONFLICT DO UPDATE … RETURNING`, so concurrent requests never receive the same number.
- **Business rules nobody has confirmed** become **configurable, visibly "Unverified" settings** (`packages/shared/src/settings-registry.ts`) carrying the open question (`uq`) they stand in for, and are logged in `docs/research/unresolved-business-questions.md`. The default is the documented behaviour; the owner changes it in Administration → Settings without a deployment.
- **Sensitive values** (the bank debit account) are masked for staff who do not handle payments, and in audit rows.

## Consequences
+ Development never stops on an unanswered question, and nothing unconfirmed is presented as fact.
− Two money representations exist in the repository (cents here, decimal strings in the Buyer Portal); each is internally consistent.
