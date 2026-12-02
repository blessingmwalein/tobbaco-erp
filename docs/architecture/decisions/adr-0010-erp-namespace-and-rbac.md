# ADR-0010 — Internal ERP namespace and role-based access as data

- **Status:** Accepted
- **Date:** 2026-11-25 (the owner opened the internal-ERP backend the same day)

## Context
The API served only the Buyer Portal (`/api/v1/buyer/**`) and a handful of staff endpoints. The internal ERP needs real sign-in, roles and permissions that an administrator can change without a deployment, selling-point restrictions and a server-side audit trail.

## Decision
- **Namespace:** `/api/v1/erp/<module>`. Every handler is staff-only. Reads that every floor screen needs (roles, settings, reference data, the admin snapshot) need only a signed-in staff user; **every write names its permission** with `@RequireStaffPermission(...)`. A route-sweep integration test fails the build if an `/erp/**` handler is public, not staff-only, or is a write without a permission.
- **Roles are data** (`roles`, `staff_user_roles`, per-user `permissionGrants` / `permissionDenies`, `staff_user_selling_points`). The 12 documented roles are created by bootstrap when missing and are **never overwritten** afterwards. Permission keys are those of `packages/shared/src/permissions.ts`, validated on every write.
- **Effective permissions** = roles ∪ grants − denies, computed by **one function** (`computeEffectivePermissions`, `packages/shared/src/rbac.ts`) used by the API, the web app and the mock layer. They are recomputed from the database on every request.
- **Safety rules** (ported from the mock and now enforced under a row lock): at least one active System Administrator remains, nobody deactivates themselves or removes their own user/role administration, system roles change only with explicit confirmation.
- **Selling-point scope:** a user with no selling points may work at all of them; otherwise services call an `assertSellingPoint` check and filter by the user's list. (The mock never enforced this; the first selling-point-aware module — daily setup — does.)
- **Staff invitations without email:** creating a user returns a one-time activation link for the administrator to hand over (SMTP is not implemented); a "reset link" does the same for a user who forgot the password. The audit trail records that a link was issued, never the link.
- **Buyer-company administration** (`/staff/buyer-organisations`, the dev mailbox) now requires `admin.users`. Previously any staff user passed `@StaffOnly()`; that was harmless while one administrator existed and is not once floor staff can sign in.
- The legacy `StaffRole` column (single value `ADMIN`) is no longer used for authorisation.
- **Audit action names** keep the mock's entity-specific names (`user.create`, `role.update`, `season.activate`, …) rather than the looser `reference-data.create/update` in `docs/security/audit-events.md`; the entity type distinguishes them.

## Consequences
+ Access is configurable and enforced on the server; the UI hides what the server would refuse.
− The role catalogue in code (`ROLES`) and in the database can diverge after an administrator edits a system role — intended; a "reset to documented defaults" action can be added later.
