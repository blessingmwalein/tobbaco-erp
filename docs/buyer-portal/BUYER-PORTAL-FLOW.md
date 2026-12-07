# Buyer Portal Workflow

This guide explains the buyer workflow from importing a Flow Disk invoice through bale receiving, reconciliation, warehouse allocation, inventory, and traceability.

## The sidebar, in the client's words

| Sidebar | What it is |
|---|---|
| **Dispatch To Warehouse** | The dispatch clerk creates the shipment, scans bales onto the truck and sends it (section 6). |
| **In Transit** | Every truck that has left and not yet arrived, with **View more info** (section 6a). |
| **Stock Management** | Receiving: when a truck arrives the receiving users scan the bales in, then arrange them on decks by grade (sections 7 to 11). *(Renamed from "Dry Stock Management": in the client's tobacco words, **Dry Stock is processed tobacco**, the cartons that come back from the factory, not the bales received from the floor.)* |
| **Decks & Pallets** | The warehouse floor: bays, and the decks in them with their capacity, grade and pallet label (section 11). |
| **Tobacco Components** | The list of components a bale can be classified as: Lamina, Fines, Short Stems, Long Stems, Mixed Stem to begin with, and the company's to change (section 12c). |
| **Receiving Reconciliation** | Per sale: what was bought, dispatched and received (sections 9 and 10). |
| **Missing Bales** | Bales that cannot be found, with the supervisor's investigation and approval (section 10a). |
| **Dispatch to Factory** | Blends: a recipe by grade, approved by a supervisor, picked from a location-sorted sheet and sent to the processing factory (section 12a). |
| **Dispatch History** / **Processing Companies** | What has been sent to the factory (with its dispatch note), and the factories themselves. |
| **Processed Tobacco Received** | Each time the factory returns cartons against a dispatch: the receipt, the carton labels and scanning each carton onto a deck (section 12b). |
| **Processing Reconciliation** | Per dispatch: bales sent against cartons returned, the loss, and closing the dispatch (section 12b). |
| **Processed Warehouses** | Where processed tobacco is kept: stock by grade, the decks, and every carton with its barcode (section 12b). |
| **Processing Reports** | *Processing Reconciliation* and *Processed Stock*, exported as PDF, CSV or Excel with the letterhead. |

## 1. Buyer login

Open:

```text
/buyer/login
```

The buyer authenticates and receives an access token used for Buyer Portal API requests.

## 2. Upload a Flow Disk

Open:

```text
/buyer/imports
```

Upload a Flow Disk CSV, for example:

```text
apps/api/samples/flowdisk/MZ_20260524_test_10.csv
```

The system:

- Shows upload progress.
- Validates the file format.
- Reads invoice metadata.
- Reads invoice charges.
- Reads grade summaries.
- Reads every bale.
- Validates barcode check characters.
- Calculates totals.
- Detects duplicate files, invoices, and barcodes.

The import initially receives the `STAGED` status.

## 3. Preview the import

The preview displays:

- Buyer and floor
- Invoice dates
- Exchange rate
- Tobacco value
- Payable totals
- Invoice charges
- Grade summaries
- Bale count and mass
- Complete bale manifest
- Validation issues

A staged import can be deleted if it is incorrect.

## 4. Confirm the import

When the preview is correct, select **Confirm import**.

The system creates:

- A buyer invoice
- Invoice charges
- A purchase record
- Bale records
- The imported bale manifest

The import changes to `COMPLETED`.

The purchase begins with receiving status:

```text
NOT_STARTED
```

Duplicate bales and duplicate invoices are rejected before confirmation.

## 5. Review the invoice

Open:

```text
/buyer/invoices
```

The invoice list supports:

- Date range filtering
- Floor filtering
- Searching
- Sorting
- Pagination

An invoice detail shows:

- Invoice header
- Buyer information
- Sale dates
- Exchange rate
- Charges
- Grade summaries
- Payable totals
- Every imported bale
- Barcode, grade, grower, lot, mass, price, and TIMB grade

Flow Disk represents the purchased tobacco only. It does **not** mean that every purchased bale has arrived.

## 6. Create a shipment, load the truck and dispatch it

The company's **dispatch clerk** (role *Dispatch Clerk*; the Warehouse Manager and Administrator can too) creates the shipment **in the system**: there is no file to import. Open:

```text
/buyer/shipments            → New shipment
```

1. **Create.** Choose the purchase (only purchases with bales still to dispatch are listed), the destination warehouse, the **truck** (registration, optional trailer), the **driver** (name, national ID, optional phone), the transporter, the loading location and **how many bales the truck carries**. The shipment starts as *Loading*: its bales are reserved but not dispatched.
2. **Scan.** On the shipment's page, scan each bale's ticket barcode onto the truck. The system refuses, with the reason, a barcode whose check character is wrong, a bale that is not on the company's purchases or belongs to another purchase, a bale already on this truck or on another shipment (naming it), and a bale that is no longer expected. **Scanning stops when the truck is full.** A scanned bale can be taken off again while the shipment is still *Loading*.
3. **Dispatch.** When the truck is loaded (or full) the clerk presses **Dispatch truck**. The bales become *Dispatched*, the shipment goes *In transit*, and nothing on it can change. A *Loading* shipment that was started by mistake is **cancelled** with a reason, which frees its bales.
4. **Split the rest.** If the purchase had 100 bales and the truck carried 50, the page shows **50 remaining on this purchase** and offers *New shipment for the remaining bales* (same purchase, warehouse, location and transporter; the next truck and driver are entered fresh). Repeat until every bale has gone. The purchase is *Partially dispatched* until the last truck leaves, then *In progress*.
5. **Export.** A dispatched shipment is exported as **CSV** (one row per bale with the truck and driver on every row) or **JSON** (the `leaflogix-shipment` layout, which the older import still reads). Every export is audited.

A purchase cannot be reconciled and closed while one of its shipments is still *Loading*.

The older **Import shipment JSON** screen has been removed from the web app; the import API remains for now but is deprecated.

Select **Mark arrived** for an in-transit shipment and confirm the receiving warehouse, actual truck registration, and arrival notes. The shipment becomes `ARRIVED`; scanning is blocked before arrival.

### 6a. See the trucks on the road

Open **In Transit** (`/buyer/shipments/in-transit`). The tiles show how many trucks, bales and kilograms are on the road and how many trucks are **overdue** (the expected arrival day has ended and the truck has not arrived). The list shows the longest-travelling truck first: shipment, truck and driver, where it is going, the load, days on the road, and the expected day.

Select **View more info** (or the row) to open the shipment: truck, trailer, driver and national ID, transporter, a timeline (created, dispatched, expected, arrived), the purchase, and every bale on board. **Mark as arrived** is there too. **Dispatched report** opens the Dispatched Shipments report already filtered to the trucks on the road.

## 7. Start a receiving session

Open:

```text
/buyer/receiving
```

Select the arrived shipment using the searchable selector and choose **Start session**.

Rules:

- Only one receiving session can be open for a shipment.
- An existing open session must be continued.
- A new session cannot be created while another session for the shipment is open.

The session starts with:

```text
OPEN
```

## 8. Scan the bales

Scan or enter each bale barcode.

For a valid barcode, the system verifies:

- Barcode format
- Buyer ownership
- Purchase membership and shipment membership
- Bale existence
- Whether it was already scanned
- Whether it belongs to the imported invoice

Successful scans show:

- Barcode
- Buyer grade
- TIMB grade
- Grower number
- Lot number
- Mass
- Purchase value

Invalid scans create visible exceptions, including:

- Invalid barcode
- Unexpected bale
- Wrong buyer
- Wrong purchase
- Duplicate scan

A bale cannot be scanned twice.

**Scanned a wrong bale by mistake?** Each wrong or rejected scan stays open as an exception, and an open exception stops the session from being confirmed ("Resolve all receiving exceptions before confirmation"). Once you have scanned the right bales, the exceptions appear on the **Stock Management** page under the scanner (and in the reconciliation drawer): press **Close** on one, or **Close all N exceptions**, and give a short note (it starts as "Scanned by mistake; the correct bales were scanned afterwards."). The note, your name and the time are kept in the audit history. **Confirm session** then works, as long as every dispatched bale has been received. Closing an exception does not receive anything: a bale of the shipment that was never scanned still blocks the confirmation.

## 9. Open reconciliation

Open:

```text
/buyer/receiving/reconciliation
```

Select the receiving session to open its right-side detail drawer.

The drawer compares:

- Dispatched shipment manifest bales
- Successfully scanned bales
- Missing bales
- Scan disputes
- Open exceptions

The session cannot be confirmed until:

- Every dispatched shipment bale is received.
- All exceptions are closed (a wrong scan that has already been closed no longer counts; it stays in the history as a rejected scan).

Exceptions are closed with a resolution note, one at a time or all together.

## 10. Confirm reconciliation

When everything matches, select:

```text
Confirm reconciliation
```

This confirms that:

- All expected bales were scanned.
- The manifest and scans reconcile.
- No unresolved receiving problems remain.

The session status becomes:

```text
CONFIRMED
```

At this point, the bales have been received but are not yet assigned to a final warehouse location.

### 10a. Missing bales: report, investigate, approve

A bale is **missing** only when someone reports it. Bales still to be dispatched are never "missing" by themselves.

1. **Report.** In the reconciliation window, **Bales not accounted for** offers *Report N not received on SHP-…* (a truck that has arrived and was scanned in short) and *Report N never dispatched* (bales no shipment will carry; allowed once nothing is still being loaded). The reason starts as *Not received* or *Not dispatched*. Staff who may flag exceptions can report.
2. **Investigate.** A **Warehouse Supervisor** (or the Warehouse Manager or Administrator) opens the record from **Missing Bales**, sets the reason (*Lost in transit*, *Not dispatched*, *Not received*, *Other*) and writes where the bale went and why.
3. **Resolve.** The investigator marks it **Found** or **Lost** with a note.
4. **Approve.** A second person approves. The one who resolved it cannot approve it too, unless nobody else in the company could (it is then recorded as self-approved). A reviewer can **send it back** with a note instead.

Until a record is approved the bale still blocks confirming the receiving session and closing the purchase, and the message says which bales are unreported and which await approval. **Approving a Lost bale** writes it off through the ledger (the bale becomes an *Exception*, its shipment line *Missing*), so the session can be confirmed and the purchase closed as a **documented shortfall**. A **Found** bale is not written off: it is received like any other.

## Reports with a letterhead

Under **Receiving Reports**: **Sales Reconciliation** (per sale: bought, dispatched, received, missing by reason, written off, awaiting approval, the result and the notes), **Dispatched Shipments** (every truck that has left, with driver and timing), **Missing Bales** (bale by bale with reason, where it went and who approved), and the older Purchase vs Shipment vs Received, Shipment Register and Bale Discrepancies.

Every report exports as **PDF**, **Excel** or **CSV**. The PDF and Excel open with the company **letterhead**: logo, name, address, contact, tax number, then the title, the filters and who generated it and when. The CSV carries the same lines above the table; add `plain=1` to the export address for the bare table a program can read. Set the address, tax number and logo under **Company Profile**.

## 11. Arrange the bales on decks (Stock Management)

A **deck** is a place in the warehouse that holds **one grade at a time** and a number of bales (its **capacity**). The pallet at the bottom of a deck is a **label** (for example `P3`): bales are not tracked per pallet. Decks are set up under **Decks & Pallets** (`/buyer/warehouses/decks`) by a warehouse manager: choose the warehouse, add a **bay**, then add **decks** with a code, a capacity (empty: no limit), optionally a **grade set aside** for the deck (empty: it takes the grade of the first bale put on it) and a pallet label. The board shows every deck with a gauge of how full it is; a deck that holds bales cannot be switched off, and a deck cannot be set aside for a grade other than the one on it.

Once bales are scanned into a receiving session, open it under **Receiving Reconciliation** and choose **Arrange on decks** (this works while the session is open or confirmed):

1. **Scan a bale.** The system names the deck its grade belongs on, in large type with the bay and pallet label, and records the bale there. The rule: a deck that already holds the grade and has room comes first (so a grade stays together); otherwise a deck set aside for the grade; otherwise the next empty deck. Decks fill in bay order, then deck order.
2. **Overflow.** When a grade fills its deck, the next bales of that grade go on the next deck, and the screen says so ("the grade's earlier deck is full, so it carries on here"). A deck never takes a second grade, and never goes over its capacity, even when two people scan at once.
3. **Put it somewhere else.** If the worker put the bale on another deck, the deck can be chosen; it must accept the grade and have room.
4. **Arrange the rest automatically** does the same for every bale still without a deck, grade by grade. It is all or nothing: if a grade has no deck left, nothing is moved and the message says which grade and how many bales.

When every received bale of a **confirmed** session is on a deck, the session becomes `ALLOCATED` (the last scan, or *Arrange the rest automatically*, completes it). The older **finalise** call still works and now means the same as *arrange the rest automatically* (a warehouse, bay or starting deck only narrows which decks may be used). The reconciliation window's *Arrange the remaining bales on decks* does the same for a whole purchase.

The system updates:

- Bale warehouse, bay and deck (row), the warehouse inventory and the deck board
- Bale movement ledger and traceability events (each placement is a `STORE` movement)
- Purchase receiving status to `PARTIALLY_RECEIVED` until every dispatched shipment is allocated
- Purchase receiving status to `COMPLETE` only after all purchased bales across all shipments are allocated or approved as lost

A manual move on **Warehouse Movements** into a deck also obeys the capacity and the grade set aside for it.

## 12. View warehouse inventory

Open:

```text
/buyer/inventory
```

Filter by:

- Warehouse
- Bay
- Row
- Tobacco component (a component, or *Not set*)
- Received date range
- Search text

The table shows:

- Barcode
- Grade
- Component
- Grower
- Lot
- Mass
- Bought price
- Received date
- Status

Clicking a bale opens its detail drawer. A Warehouse Manager, Supervisor or Administrator can also tick bales and press **Set component** (section 12c).

## 12a. Dispatch to Factory: blend, approve, pick, scan, send

A **blend** is what the processing factory is to receive: a **recipe by grade** (how many bales of each grade). It goes through these steps, each by the person whose role allows it:

1. **Prepare** (Operations Officer, Warehouse Manager or Supervisor). Under **Dispatch to Factory** choose *New blend*: a name, the **factory** (add it first under *Processing Companies*) and the recipe. A recipe line is a **grade** and, if wanted, a **tobacco component** (*Any component* when left alone), with the number of bales. Each line shows how many bales it can be filled from (that grade and component, in stock on a deck, held by no other blend) and **Show eligible bales** lists them, oldest first. Asking for more than is available is flagged. The same grade can be asked for again in another component. Save it as a **draft**, or **send it for approval**.
2. **Approve** (Warehouse Supervisor, Warehouse Manager or Administrator). Approving **reserves the oldest bales** of each grade (the earliest received, ties broken by barcode). It is **all or nothing**: if any grade is short, nothing is reserved and the message names every short line ("L4OMA · Lamina needs 40, 32 available"). A line that names a component takes only bales of that grade **and** component (a bale not classified yet does not count for it); a line with no component takes any bale of the grade, but only from what the component lines leave over. The person who prepared the blend does not approve it too, unless nobody else could (recorded as self-approved). The supervisor can **send it back** with a note, which returns it to a draft. A reserved bale cannot be moved or sent any other way until its blend is sent or cancelled.
3. **Swap** (supervisor). A reserved bale that cannot be found is **swapped** for the next oldest bale of the same grade, and of the same component when the line asks for one (not one already collected).
4. **Print Picking Instructions** (staff who collect). A **location-sorted PDF** with the company letterhead: every reserved bale with its deck, bay, pallet label, barcode, grade, **component**, grower / lot, mass and **collection status**, in the order a person walks the warehouse (bay, then deck, then barcode), with a box to tick. The top of the sheet totals what is **reserved, collected and still outstanding** (bales and kg). It is built from the reservations as they are when it is printed, so **a reprint shows what has already been collected**. Printing starts the picking.
5. **Scan to confirm collection** (staff). They take the sheet in, find each bale and scan its ticket barcode at the barcode station. A bale that is not reserved for this blend, is reserved for another blend (named), was already collected, or whose barcode is wrong is refused with the reason. A collection can be undone until the blend is sent. When the last bale is scanned the blend is **collected**.
6. **Dispatch to factory.** The collected bales leave the warehouse in one dispatch (through the stock ledger), the reservations are released, and the blend is **sent**. A **dispatch note** (PDF with the letterhead and a place for the factory to sign) is available from the blend and from **Dispatch History**.

A blend can be **cancelled** with a reason until it is sent; its reserved bales are then free for other blends.

## 12b. Processed tobacco back in cartons: receive, label, store, reconcile

The factory returns the blend as **cartons**, each of a processed grade. The steps, by the Warehouse Manager, the Operations Officer or an Administrator (the roles with *receive returns*; the Supervisor, Finance and Viewer can read but not receive, and see a note saying so instead of the buttons). The buttons are on the dispatch (*Receive processed tobacco*), on the **Dispatch History** list (a *Receive processed tobacco* button on each dispatch not yet closed), on the sent blend under **Dispatch to Factory**, and on **Processed Tobacco Received**:

1. **Set up a processed warehouse** (once, Warehouse Manager). Under **Decks & Pallets** use *Add warehouse*, choose the *processed* kind, then add its bays and decks (capacity, grade set aside, pallet label) exactly as for the stock warehouses.
2. **Receive processed tobacco.** From the dispatch page (*Receive processed tobacco*) or **Processed Tobacco Received**: choose the dispatch and the processed warehouse, then enter the **number of cartons and the total kg for each processed grade** the factory delivered. A grade can appear once, each carton must be at least 0.1 kg, and a closed dispatch takes nothing more. The system gives **every carton its own barcode** (`C`, an eight-digit number and a Code 39 check character); the kg of a grade are spread over its cartons in tenths so they add up exactly (100.0 kg over 3 cartons is 33.4, 33.3, 33.3).
3. **Print the labels.** *Print carton labels* produces an A4 sheet of 21 Code 39 labels (3 × 7) for the receipt; the print is recorded. Stick one label on each carton.
4. **Scan each carton onto a deck.** On the receipt, scan a carton's label: the system picks the deck by the **same rules as Stock Management** (bales): a deck holds one grade, a full deck overflows to the next deck, a new grade takes an empty deck (or the deck set aside for it). The scanner refuses, with the reason, a barcode that is wrong, belongs to no carton of the company, belongs to another receipt (named), or is already on a deck. *Put the rest on decks automatically* places every carton still waiting in one go. A receipt with no carton on a deck yet can be **cancelled** with a reason.
5. **Receipt complete.** When the last carton is on a deck the receipt is **confirmed** by itself; the first carton stored moves the dispatch to *partly returned*. The factory may return the blend in several receipts.
6. **Reconcile the mass.** The dispatch page and **Processing Reconciliation** show **kg sent** (the bales) against **kg back** (the cartons), the **loss** in kg and per cent, the yield, and the cartons not yet on a deck. When everything that is coming has come back and every carton is on a deck, **Close dispatch** with a written explanation (including any loss): the bales sent are then accounted for by the cartons, and no more can be received against it.
7. **See the stock.** **Processed Warehouses** shows, for a processed warehouse, the cartons in stock by grade, the decks with their fill, and every carton with its barcode, deck and receipt. The two **Processing Reports** list the same figures, with filters, and export as PDF, CSV or Excel with the letterhead.

## 12c. Tobacco components: classify the bales

A bale keeps its **buyer grade** and **TIMB grade** and carries one more classification, its **tobacco component**: *Lamina, Fines, Short Stems, Long Stems* or *Mixed Stem*. Nothing is assumed about how a component is processed or in what proportion it is blended: it is a label that the blend recipe and the stock figures use.

- **The list is the company's to configure.** Under **Tobacco Components** (Inventory) a Warehouse Manager or Administrator can add a component, rename it or switch it off. Each shows how many bales carry it. A component's code never changes, so renaming it never touches the bales or blends that use it. A component that is switched off cannot be given to more bales, but those that have it keep it. A new company starts with the five defaults.
- **When the bale is received** (Stock Management, section 8): choose the component above the scanner and every bale you scan is recorded with it, until you change the choice. *Leave as it is* records nothing. A bale that already has a component keeps it.
- **Afterwards** (Warehouse Inventory, section 12): tick bales and choose **Set component** (up to 500 at a time) to set, change or clear it. This needs the permission *Set or change the tobacco component*, held by the Warehouse Manager, the Warehouse Supervisor and the Administrator. A bale that a blend is holding for a different component is left as it is, with the reason; the others change.
- **Every change is recorded** in the audit trail (*bale.component.changed*): who, when, the old and the new value, and the reason or the receiving session.
- **Blends** use it (section 12a): a recipe line can ask for a grade in a component; approval, the eligible-bales list, the swap and the picking sheet all respect it.
- It also shows in the Inventory Position report and the bale's detail drawer.

## 13. View bale traceability

The bale detail drawer shows:

- Import and purchase reference
- Invoice sale date
- Buyer and TIMB grades
- Grower and lot
- Weight
- Bought price
- Receiving details
- Current warehouse
- Current bay
- Current row
- Warehouse movement history
- Scan and ledger events

The standalone traceability page is:

```text
/buyer/traceability
```

## Status summary

### Flow Disk import

```text
STAGED → COMPLETED
```

### Receiving session

```text
OPEN → CONFIRMED → ALLOCATED
```

### Incoming shipment

```text
IN_TRANSIT → ARRIVED → RECEIVING → RECONCILIATION_REQUIRED → CONFIRMED → ALLOCATED
```

### Purchase receiving

```text
NOT_STARTED → PARTIALLY_DISPATCHED → IN_PROGRESS → PARTIALLY_RECEIVED → COMPLETE
```

### Bale

```text
EXPECTED → IN_STOCK
```

## Important distinction

- `CONFIRMED` means all bales were scanned and reconciliation passed.
- `ALLOCATED` means the bales were assigned to a warehouse, bay, and row.
- A purchase can be partially dispatched and can have more than one incoming shipment.
