# Bot invoice intake for Timothy’s Toolbox

In **Inventory → Bot drafts → Invoices to attach**, a reviewer can preview a vendor PDF and attach it to an existing purchase order. Each submission consists of one JSON request and its PDF in the connected folder.

```text
document-storage/timothys-toolbox/po-invoices/
```

## Publishing a submission

1. Create the inbox if it is missing. Choose a unique request ID and a distinct PDF filename for the submission.
2. Write the complete PDF first, for example as `finance-20261208-0001.pdf.tmp`. Close it and rename it to `finance-20261208-0001.pdf`.
3. Write the JSON as `finance-20261208-0001.json.tmp`. Close it and rename it to `finance-20261208-0001.json` **last**. Leave the published files in place for review. The app owns the `approved/` and `rejected/` subfolders.

Refresh the Bot drafts tab to load new submissions. Standalone PDFs and temporary files are ignored. A JSON waiting for its matching temporary PDF stays out of the list until the PDF is published. A final JSON with neither a PDF nor a matching temporary file appears with a missing-PDF reason.

## JSON format

```json
{
  "schemaVersion": 1,
  "requestId": "finance-20261208-0001",
  "org": "timothy",
  "createdBy": "Business Finance",
  "createdAt": "2026-12-08T15:30:00-05:00",
  "poNumber": "EX-001",
  "invoiceDate": "2026-12-08",
  "invoiceNumber": "INV-104",
  "shipDate": "2026-12-07",
  "carrier": "Example Freight",
  "tracking": "TRACK-104",
  "pdfFile": "finance-20261208-0001.pdf"
}
```

| Field | Requirement |
| --- | --- |
| `schemaVersion`, `org` | Required. Use the number `1` and the string `"timothy"`. |
| `requestId` | Required. Use 8–100 ASCII letters, digits, dots, underscores or dashes. Begin with a letter or digit. IDs are case-sensitive. |
| `createdBy`, `createdAt` | Required. Supply a non-empty bot name of up to 100 characters and an ISO 8601 timestamp with a time zone, up to 64 characters. |
| `poNumber` | Required non-empty text, up to 100 characters. Matching ignores capitalization and surrounding spaces and requires the entire PO number. |
| `invoiceDate` | Required real calendar date in `YYYY-MM-DD` form. |
| `pdfFile` | Required local filename ending in `.pdf`, up to 255 characters. Use the final filename, including its extension, without directory components. |
| `invoiceNumber`, `carrier` | Optional non-empty text, up to 100 characters each. |
| `shipDate` | Optional real calendar date in `YYYY-MM-DD` form. |
| `tracking` | Optional non-empty text, up to 200 characters. |

Omit optional fields to preserve their existing PO values. The JSON limit is 64 KiB and the PDF limit is 25 MiB. The PDF must begin with the five bytes `%PDF-`.

## Review and decisions

**Attach** files the original under the vendor’s incoming invoices, embeds a browser copy in the PO’s documents, sets the invoice date and calculates the due date from the PO’s current payment terms. For example, Net 30 adds 30 calendar days. The order keeps its status, items, quantities and total. Receiving inventory and splitting backorders are separate actions.

The card warns if the PO already has an invoice date or documents. The reviewer can still attach the PDF. The new invoice date replaces the old date and all earlier documents are retained.

**Reject** moves the submission to `rejected/` and records the reason. Attach is blocked for malformed or oversized JSON, unknown keys, invalid values or dates, a different organization, a missing or oversized PDF, an unsafe filename, or a file with the wrong extension or magic bytes. The card also identifies unknown, ambiguous, recently deleted and already Paid POs. For unreadable files, restore folder access and refresh. When the JSON cannot identify a safe companion file, rejection archives only the JSON.

## Duplicates and retries

Each attached document has an ID derived from the request ID. The app checks active and recently deleted POs inside the same IndexedDB transaction that appends the invoice. It also checks the approved archive, so restoring an older browser backup cannot reattach an archived request. If pending JSON files reuse an ID, the first filename in sort order takes precedence.

After a successful attachment, both input files move to `approved/`. Each decision writes the original files and a `.result.json` note before removing the reviewed inbox files. The note gives the PO number or rejection reason and the archived filenames, including any suffix needed to preserve existing files. The app verifies copies and checks the source files again before removal.

If the database save fails, retry **Attach** after correcting the problem. The same submission reuses its stored PDF. If the PO was saved and filing was interrupted, refresh and choose **Finish filing in approved**. This completes the move without appending another document. An interrupted rejection can likewise finish filing in `rejected/`. Backup, import and Cloud Sync carry the invoice metadata, embedded PDF, storage reference and duplicate marker with the PO.
