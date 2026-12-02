# ADR-0009 — File imports go through adapters; development uses clearly-labelled sample adapters

- **Status:** Accepted
- **Date:** 2026-11-25

## Context
Real TIMB files are encrypted and their layout and key handling are not documented (UQ-13); the real Flow Disk and shipment formats are known only from samples. Imports must still be built, tested and demonstrated.

## Decision
- Every file format sits behind an adapter with an identity and a label (`detect`, `parse`). Business logic receives parsed rows, never raw files.
- **Sample adapters** read plain-text development files that follow the documented column layout. They are labelled in the UI and the API ("DEV SAMPLE — not real TIMB decryption", UQ-13) and are never presented as the real thing. A placeholder adapter for the real format fails with an explicit "awaiting the format and decryption specification" result.
- **Idempotency by business key** (booking id, grower number, creditor code, invoice number), **partial success** (valid rows are imported, invalid rows are reported), **FAILED** when a file is blocked outright; the raw file and a checksum are kept; the row-error report is downloadable.
- Imports run synchronously in one request and one transaction (files are limited by the 4 MB request cap on Vercel); larger inputs need a different upload path.
- Test data is generated or hand-written sample files — never real buyer or grower data.

## Consequences
+ The real TIMB adapter drops in without touching business rules.
− Until it exists the TIMB module cannot be used on real files.
