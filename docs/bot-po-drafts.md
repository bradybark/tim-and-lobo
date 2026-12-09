# Bot PO drafts (Timothy's Toolbox)

Bots can leave **draft** purchase orders for Timothy's Toolbox as small JSON files.
The owner reviews them in the app's **Bot drafts** tab (Inventory > Bot drafts) and
presses **Approve** or **Reject**. Bots never create real purchase orders, never
change existing data, and never place orders or move money.

This repository is public. Never put real vendor data, prices, secrets or login
emails in the repo, in examples or in tests.

## Where bots drop files

```
<OneDrive>/document-storage/timothys-toolbox/po-drafts/<requestId>.json
```

`document-storage` is the folder the app already uses for filed documents, and
`timothys-toolbox` is the folder the app uses for the `timothy` organization
(see `getOrganizationStorageFolder` in `src/utils/documentStorage.js`).
The `po-drafts` folder is created by the bot on first use if it is missing.

The app only reads `po-drafts/*.json`. When the owner decides, it moves the file
(unchanged) into `po-drafts/approved/` or `po-drafts/rejected/` and writes a small
`<name>.result.json` note beside it with the decision, time, PO number or reason.
Bots should not write into `approved/` or `rejected/`.

Bots should write the file under a temporary name (for example `.tmp`) and rename
it to `.json` when complete, so the app never reads a half-written draft.

## File format (schemaVersion 1)

```json
{
  "schemaVersion": 1,
  "requestId": "bf-20261208-0001",
  "org": "timothy",
  "createdBy": "Business Finance",
  "createdAt": "2026-12-08T16:30:00-05:00",
  "vendorId": "1700000000000",
  "vendorName": "Example Vendor",
  "orderDate": "2026-12-08",
  "items": [
    { "sku": "EXAMPLE-1", "description": "Example item", "qty": 10, "unitPrice": 4.25 },
    { "sku": "EXAMPLE-2", "qty": 5, "unitPrice": null }
  ],
  "notes": "Optional note for the reviewer."
}
```

| Field | Rules |
| --- | --- |
| `schemaVersion` | Must be `1`. |
| `requestId` | Required, unique per draft (idempotency key). 8-100 characters: letters, numbers, `.`, `-`, `_`. Resending the same `requestId` never creates a second PO. |
| `org` | Must be `"timothy"`. |
| `createdBy` | Required bot name, up to 100 characters. |
| `createdAt` | Required ISO 8601 timestamp with a time zone. |
| `vendorId` / `vendorName` | At least one. `vendorId` (matches the vendor's id in the app) wins. A `vendorId` that does not exist is **not** replaced by a name match. `vendorName` matches case-insensitively and must match exactly one vendor. |
| `orderDate` | Optional `YYYY-MM-DD`. Defaults to the day it is approved. |
| `items` | 1-200 lines. Each: `sku` (required), `description` (optional), `qty` (number > 0), `unitPrice` (number >= 0, or `null` if unknown). |
| `notes` | Optional, up to 2000 characters. |

Unknown fields are rejected. Files over 256 KB, files that are not valid JSON, and files
that break any rule above are shown in the tab as **Invalid draft** with the reasons.
They are never approved, moved or deleted by the app.

## What the owner sees and what Approve does

For each valid draft the tab shows the bot, request id, vendor match, each line
(SKU matched against the vendor's product list, catalog price and a warning when it
differs, missing prices), the computed total, and the notes.

**Approve** is enabled only when the vendor is matched, every line has a price, and no
PO was already created from that `requestId`. It then:

1. Appends one new PO to the Timothy's purchase-order list, using the same record shape as
   the manual "new purchase order" form, with status `Draft` and the next PO number for that
   vendor. Two optional fields are added: `sourceRequestId` and `createdBy`.
   Existing POs are never changed or removed.
2. Moves the draft file to `po-drafts/approved/`.

The new PO stays a `Draft` in Purchase Orders until the owner reviews and sends it as usual.
If the file cannot be moved after the PO is saved, the draft shows as "Already approved"
with a **Move file to approved** button; no second PO is created.

**Reject** (with an optional reason) only moves the file to `po-drafts/rejected/`.

If the document-storage folder permission has not been granted in this browser session, the tab
says so and does nothing until the folder is reconnected.

## Out of scope

Lobo purchase orders, outgoing orders, and any bot-side API. Bots read data from the app's
existing Cloud Sync backup file, not from this feature.

## If an approved PO is deleted later

Timothy's Toolbox purchase orders can be deleted from the order's edit screen (a typed
confirmation is required). Deleting moves the PO to **Recently deleted**, where it can be
restored. A bot-created PO keeps its `requestId` while deleted, so approving the same
draft again never creates a second PO, and its PO number is not reused.
