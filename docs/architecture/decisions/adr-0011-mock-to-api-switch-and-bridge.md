# ADR-0011 — Moving from the mock layer to the API module by module (switch + hydration bridge)

- **Status:** Accepted. Supersedes the "service interface" layer proposed in ADR-0002 (it was never built; pages call `@/mock/hooks` and `@/mock/domain/*` directly).
- **Date:** 2026-11-25

## Context
Pages pass mock operations `(ctx, input) => result` to `useAction` and read through selectors over the whole `MockDb` (`useDbQuery`, `useDb`). 85 files import `@/mock/*`. The owner wants modules to move to the real API one at a time, keeping the mock as the fallback until the API is verified.

## Decision
- **Switch:** `NEXT_PUBLIC_ERP_API_MODULES` (comma list or `all`; default empty = everything on the mock, demo user picker, existing tests unchanged). `apps/web/src/erp/config.ts`.
- **Real sign-in whenever any module is on the API** (the API needs a bearer token): email + password, activation and reset pages; the demo user picker is hidden. The staff session sets `useSession.userId` to the API user's id so everything that resolves "the current user" keeps working.
- **Facade hooks per module** (`erp/hooks/<module>.ts`): `useErpAction(module, mockOp, apiFn, options)` has the **same contract as `useAction`** (`run` never rejects; `{ok,data}|{ok:false,error}`; toasts) and the API error is rebuilt as the `AppError` / field error the page already handles (`erp/errors.ts`). Pages change an import and a hook name — nothing else.
- **Hydration bridge** (`erp/bridge.tsx`): the API-owned collections (users, roles, settings, reference data, and later growers, bookings, …) are copied **read-only** into the mock store so the modules that still run on the mock can read them. Because users and roles arrive that way, UI permission checks keep working unchanged. In API mode the mock database uses its own storage key.
- **Not bridged:** `audit` and `notifications` — mock modules keep writing their own until they migrate; the Audit page reads `/erp/audit` directly in API mode.
- **Known limits of mixed mode (intentional, documented):** a server-side check that looks at a later module's data (e.g. Start of Day's "no earlier Draft/Balanced sales") sees an empty table until that module is on the API; mock operations must not write to a bridged collection (the next refresh overwrites it). The bridge shrinks as modules move and is deleted with the last one.

## Consequences
+ Each module can be verified against the real API in isolation, and rolled back by removing it from the list.
− A temporary layer (the bridge) exists; it has a defined end.
