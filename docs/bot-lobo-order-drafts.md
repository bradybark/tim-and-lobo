# Lobo customer order drafts

Bots can propose outgoing customer orders. The owner opens **Lobo → Outgoing Orders → Bot drafts** and reviews each file before deciding. Only **Approve** creates an order. Timothy’s [vendor PO drafts and invoices](bot-po-drafts.md) use a separate inbox.

Connect the shared `document-storage` folder in Settings and grant read/write access. If the app uses a custom `VITE_ORG_CONFIG`, include both `outgoingOrders` and `botOrderDrafts` in Lobo’s features.

## Inbox

```text
<OneDrive>/document-storage/lobo/order-drafts/<requestId>.json
```

The bot creates the inbox if necessary. Write a complete UTF-8 file with a temporary extension such as `.tmp`, then rename it to `.json`. Use a new request ID for each new order and keep that ID on retries. Leave the `approved/` and `rejected/` folders to the app.

The app reads only JSON files directly in the inbox. A missing folder or an empty folder means there is nothing to review. Use **Refresh** after adding or correcting a file. Malformed, unreadable, oversized or invalid drafts stay in the inbox with an explanation. If several valid files have the same request ID, the first in filename order is shown for review and the others are flagged.

## Schema version 1

All examples use synthetic data. Keep real business data, prices, account details and secrets out of this public repository.

```json
{
  "schemaVersion": 1,
  "requestId": "example-2026-0001",
  "org": "lobo",
  "createdBy": "Example bot",
  "createdAt": "2026-03-01T14:00:00-05:00",
  "customerName": "Example Customer",
  "poNumber": "PO-2026-0001",
  "date": "2026-03-02",
  "paymentTerms": "Net 30",
  "items": [
    { "sku": "EXAMPLE-1", "description": "Example item", "qty": 2, "price": 10 }
  ],
  "shippingCost": 3.5,
  "isPartnerShipping": true,
  "shippingCompany": "Example Carrier",
  "tracking": "EXAMPLE-1",
  "notes": ""
}
```

The following example uses the supported aliases and the customer’s default terms. The second line needs a saved customer price before the owner can approve it.

```json
{
  "schemaVersion": 1,
  "requestId": "example-2026-0002",
  "org": "lobo",
  "createdBy": "Example bot",
  "createdAt": "2026-03-01T19:00:00Z",
  "customerId": "42",
  "customer_po_number": "PO-2026-0002",
  "order_date": "2026-03-02",
  "lines": [
    { "sku": "EXAMPLE-1", "qty": 2, "unitPrice": 10 },
    { "sku": "EXAMPLE-2", "qty": 1 }
  ]
}
```

The file limit is **256 KiB**. The app rejects unknown fields at both levels, including order IDs, invoice numbers, backorder quantities and unit costs. Supply JSON numbers and booleans without quotes.

| Field | Rules |
| --- | --- |
| `schemaVersion`, `org` | Required. Use `1` and `"lobo"`. |
| `requestId` | Required, case-sensitive, 8–100 characters. Start with an ASCII letter or digit. Subsequent characters may also include `.`, `-` and `_`. |
| `createdBy`, `createdAt` | Required. A nonblank bot name up to 100 characters and an ISO 8601 timestamp with a time zone. |
| `customerId`, `customerName` | Supply at least one. The ID can be an integer or nonblank text up to 100 characters. The name can have up to 200 characters. See matching below. |
| `poNumber` or `customer_po_number` | Required customer PO number, nonblank text up to 100 characters. If both appear they must agree. |
| `date` or `order_date` | Optional real calendar date in `YYYY-MM-DD`. Both values must agree if supplied. Defaults to the UTC day of approval, like a new manual order. |
| `paymentTerms` | Optional. Use `Due on Receipt`, `Net 15`, `Net 30`, `Net 45` or `Net 60`. Defaults to the matched customer’s terms, then `Due on Receipt` if empty. Supply an allowed value if the saved terms are unsupported. |
| `items` or `lines` | Required list of 1–200 items. Supply exactly one of the two keys. |
| `shippingCost` | Optional nonnegative number, default `0`. This is an internal cost. The customer total includes only the line subtotals. |
| `isPartnerShipping` | Optional boolean, default `false`. Sets the manual form’s **Partner Pay?** checkbox. |
| `shippingCompany`, `tracking` | Optional text up to 100 and 200 characters respectively. Both default to empty strings. |
| `notes` | Optional reviewer-only text, up to 2,000 characters. Bots should leave this blank. The app shows it on the review card and keeps it out of the order and customer documents. |

### Line items

| Field | Rules |
| --- | --- |
| `sku` | Required nonblank text up to 64 characters. After trimming, the SKU must match an inventory SKU in Lobo’s settings exactly, including case. |
| `description` | Optional text up to 500 characters, shown only for review. |
| `qty` | Required number greater than zero. |
| `price` or `unitPrice` | Nonnegative number. If both appear they must agree. An explicit zero is a real price. Omit the price or use `null` to look up the first matching SKU in the customer’s pricing records. The card marks prices from that lookup. |

## Matching, approval and recovery

Only non-partner customers are eligible, just as in manual entry. Partner Pay applies to shipping and does not change customer eligibility. An ID is compared as text and takes precedence over the name. An unknown ID blocks approval even if the name matches. For name-only drafts the app trims the company names, ignores case and requires exactly one match. Use the ID to resolve ambiguity. The order stores the matched customer’s numeric ID.

Review the customer, PO, date, terms, lines, totals, shipping and notes. Approval requires a matched customer, supported terms, matched SKUs and a price for every line. Correct the file or the corresponding app records and refresh if a check fails.

- **Approve** checks the reviewed file again and appends one new, unpaid order under **Outgoing Orders**. Each line uses the inventory cost for its SKU, or zero if unavailable. Backordered quantities, adjustments and processing fees start at zero. File references are empty. The invoice number stays blank until invoice generation. Approval leaves customers, inventory and pricing unchanged.
- **Reject** accepts an optional reason and moves the file without creating an order.
- The app copies the reviewed file into `approved/` or `rejected/`, verifies the copy and writes a matching `<name>.result.json` note. It checks the original again before removing it. Existing filenames get a unique suffix on the new pair. Each note includes the decision, timestamp, original filename and `requestId`. Approval adds `orderId` and `poNumber`. Rejection adds `reason`.

A decision lock prevents repeated clicks. The app checks `sourceRequestId` and chooses an unused numeric order ID inside the same IndexedDB transaction that appends the order. It verifies the saved ID and request before moving the file. The order retains `sourceRequestId` and `createdBy` through edits and invoicing.

If the order was saved but filing failed, reconnect or refresh and choose **Move file to approved**. This only retries filing. A second approval of a request already in the outgoing orders list cannot create another order. The check covers windows sharing the same browser data. OneDrive sync does not coordinate separate browser databases. Use one browser profile for approvals and keep the archive to avoid replaying requests after deleting orders or restoring older backups.
