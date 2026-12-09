import { useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { describePurchaseOrderForDelete, isDeleteConfirmationValid } from '../utils/purchaseOrderDeletion';
import { formatDate, formatMoney } from '../utils/printablePurchaseOrder';

// Step 3 of deleting a purchase order: read the details, then type the PO number.
// Nothing happens until the typed number matches. Cancel or Escape closes it
// without changing anything. Clicking the dimmed background does nothing, so a
// stray click cannot dismiss (or confirm) it.
export default function DeletePurchaseOrderDialog({ po, vendorName, busy, error, onCancel, onConfirm }) {
  const [typed, setTyped] = useState('');
  const inputRef = useRef(null);
  const details = describePurchaseOrderForDelete(po, vendorName);
  const unlocked = isDeleteConfirmationValid(po, typed);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (event) => { if (event.key === 'Escape' && !busy) onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const rows = [
    ['PO number', details.poNumber],
    ['Vendor', details.vendorName || 'Unknown vendor'],
    ['Order date', details.orderDate ? formatDate(details.orderDate) : '—'],
    ['Status', details.status || '—'],
    ['Line items', String(details.lineCount)],
    ['Total', formatMoney(details.total)],
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <form
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-po-title"
        aria-describedby="delete-po-warning"
        className="w-full max-w-lg space-y-4 rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800 dark:text-gray-100"
        onSubmit={(event) => { event.preventDefault(); if (unlocked && !busy) onConfirm(); }}
      >
        <h2 id="delete-po-title" className="flex items-center gap-2 text-lg font-bold text-red-700 dark:text-red-300">
          <AlertTriangle className="h-5 w-5" /> Delete purchase order {details.poNumber}?
        </h2>

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded border border-gray-200 p-3 text-sm dark:border-gray-600">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-gray-500 dark:text-gray-400">{label}</dt>
              <dd className="break-words font-medium">{value}</dd>
            </div>
          ))}
        </dl>

        <div id="delete-po-warning" className="space-y-2 text-sm">
          <p>This takes the order off your Purchase Orders list, reports and totals.</p>
          <p>It is not erased. It moves to <strong>Recently deleted</strong>, where you can restore it exactly as it was.</p>
          <p>If you already sent this order to the vendor, deleting it here does not cancel it with them.</p>
        </div>

        <label className="block text-sm font-medium">
          To confirm, type <code className="rounded bg-gray-100 px-1 py-0.5 dark:bg-gray-700">{details.poNumber}</code>
          <input
            ref={inputRef}
            type="text"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={typed}
            disabled={busy}
            onChange={(event) => setTyped(event.target.value)}
            className="mt-1 block w-full rounded border border-gray-300 bg-white p-2 font-mono dark:border-gray-600 dark:bg-gray-700"
          />
        </label>

        {error && <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-300">{error}</p>}

        <div className="flex flex-wrap justify-end gap-3 pt-2">
          <button type="button" disabled={busy} onClick={onCancel}
            className="rounded border border-gray-300 px-4 py-2 text-sm font-medium hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:hover:bg-gray-700">
            Cancel
          </button>
          <button type="submit" disabled={!unlocked || busy}
            className="rounded bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-40">
            {busy ? 'Deleting…' : 'Delete this order'}
          </button>
        </div>
      </form>
    </div>
  );
}
