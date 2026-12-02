# ADR-0008 — Bale inventory is a ledger: movements and events are immutable, stock is derived

- **Status:** Accepted (recorded retroactively — Buyer Portal, 2026-11-17)
- **Date:** 2026-11-25

## Context
Buyers need to trust where every bale is and how it got there, including after corrections.

## Decision
- `bale_movements` and `bale_events` are **append-only**: a database trigger (`forbid_ledger_mutation()`) rejects UPDATE and DELETE. A correction is a new reversing record, never an edit.
- A bale's current location and status are a **projection** kept in step inside the same transaction as the movement that causes it; the ledger is the evidence, the projection is the convenience.
- Quantities are decimal strings (`Decimal`), never floating point.
- Reconciliation reports derive "outstanding" and "missing" from the ledger and the shipment manifest instead of trusting status values the code does not always write.

## Consequences
+ Any bale's history can be replayed and audited; no silent edits are possible even by a bug.
− Corrections need explicit reversing operations (more code, deliberately).
− The internal ERP's own bale and sale ledger (Phases 5–10) follows the same rule; ADR-0012 sets the money convention it uses.
