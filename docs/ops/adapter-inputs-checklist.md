# What the real connections need from you (stage I7)

Written 2026-12-16. The internal ERP runs end to end on simulated connections that say so on screen ("not connected — simulated"). Each real connection below is blocked on something only you or a third party can supply. Nothing here blocks the rehearsal of the sale day (stage I6); it blocks the day the system replaces the old one.

How each one gets built once its inputs arrive: a port (the contract in `docs/architecture/integration-boundaries.md`), a test suite both the simulated and the real adapter must pass, secrets in the environment (never in the code), a sandbox run first, and the screen shows "connected" only when the real adapter says it is.

| # | Connection | Ask whom | Ask for exactly this | Meanwhile |
|---|---|---|---|---|
| 1 | **TIMB files** (grower register, creditor register, bookings, stop orders) — UQ-13, UQ-07 | TIMB, or Ethical's IT | The file layout of all four kinds (today only bookings and stop orders are known, from the manuals); the encryption method and how the key is given (the key is chosen by the filename prefix, `ELS` for bookings, `EL` for stop orders); two or three real files per kind, names and amounts scrambled if you wish; whether TIMB also offers a web service; what should happen when a stop-order file of the same prefix is uploaded twice | A sample-file importer reads plain CSV/JSON and says on screen it is not real TIMB decryption |
| 2 | **The scale** (Intelliscale) | The scale supplier | How it talks (serial cable, USB, network, supplier software); the message it sends per weighing, with a recording of a few; how a scale is identified; whether it can send to a server or only to the computer it is plugged into | "Weigh next bale" simulates a reading keyed by the scale barcode |
| 3 | **Ticket printer** | Whoever runs the printing room | Printer make and model; the language it prints (ZPL, ESC/POS, plain browser print); one printed ticket and its size; whether tickets print from the clerk's computer or a shared one | Printing is recorded in the audit trail; the ticket is previewed, not sent to a printer |
| 4 | **Grower payments: bank file and CloudPay** — UQ-23, UQ-12 | The bank, and CloudPay | The bank's own specification of the payment file (the columns we use come from the manual, not from the bank); CloudPay's API documents and a sandbox login; how a payment is reported as paid or failed (callback, statement file, portal); what happens on a part-payment and how a failed line is re-issued; what the "Payment Gateway" field means | The file is generated and downloaded; "paid" is only ever set by a person recording the bank's confirmation. The CloudPay button is a mock that the server refuses in production. **Nothing sends money.** |
| 5 | **Email** (account activation and password reset links) | You choose a provider | The provider and an account; the sender address and domain, and access to its DNS records so the mail is not marked as spam | Links are shown to the administrator on screen instead of being emailed |
| 6 | **Warehouse shipment file** — UQ-12 | Each receiving warehouse (CURVERID and the others) | The file format they accept for an incoming dispatch | A generated file follows the manual's layout; it is kept as history, never rewritten |
| 7 | **Barcode scanners** | — | Nothing: they behave as a keyboard | Works today |

## Questions that gate real money (not about connections)

Deductions and payments stay switched off in production until these are answered in writing: UQ-04 (local currency naming and how a payout is split between USD and local), UQ-05 (deduction rates, basis and rounding), UQ-06 (what creates an approval and who decides; how pay batches are numbered, including whether they should start at 1001), UQ-07 (a stop-order file of the same prefix uploaded twice), UQ-22 (a deduction larger than the sale; part-paid stop orders), UQ-23 (how a bank or CloudPay reports success or failure, above). The full wording is in `docs/research/unresolved-business-questions.md`.

## Suggested order

Ask for 1 and 4 first: they have the longest waits (a third party must answer) and 4 gates real money. Then 2 and 3, which need someone on the floor. 5 and 6 are quick.
