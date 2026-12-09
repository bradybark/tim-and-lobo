import { useEffect, useRef, useState } from 'react';
import { Check, Eye, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { getOrganizationDocumentStoragePath } from '../utils/documentStorage';
import { decidePoInvoice, listPoInvoiceFiles, PO_INVOICES_FOLDER, reviewInvoiceEntry } from '../utils/poInvoiceStorage';
import { formatMoney } from '../utils/printablePurchaseOrder';
import { purchaseOrderTotal } from '../utils/purchaseOrders';

const panel = 'space-y-3 rounded-lg bg-white p-4 shadow dark:bg-gray-800';
const button = 'inline-flex items-center gap-2 rounded px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50';
const secondary = `${button} border border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700`;
const muted = 'text-sm text-gray-600 dark:text-gray-300';

function PdfPreview({ pdf, onClose }) {
  const dialog = useRef(null);
  const frame = useRef(null);
  useEffect(() => {
    const url = URL.createObjectURL(pdf.slice(0, pdf.size, 'application/pdf'));
    frame.current.src = url;
    dialog.current.showModal();
    return () => URL.revokeObjectURL(url);
  }, [pdf]);
  return (
    <dialog ref={dialog} onClose={onClose} aria-label={`Preview ${pdf.name}`}
      className="m-auto w-11/12 max-w-5xl rounded-lg bg-white p-4 text-gray-900 backdrop:bg-black/50 dark:bg-gray-800 dark:text-gray-100">
      <header className="mb-3 flex items-center justify-between gap-3">
        <strong className="break-all">{pdf.name}</strong>
        <button type="button" className={secondary} onClick={() => dialog.current.close()}><X size={16} /> Close</button>
      </header>
      <iframe title={pdf.name} ref={frame} className="h-[75vh] w-full" />
    </dialog>
  );
}

function InvoiceCard({ entry, analysis, vendors, busy, onDecide }) {
  const [preview, setPreview] = useState(false);
  const { po, blockers, warnings, recovery } = analysis;
  const filed = entry.filed?.decision || (recovery ? 'approved' : null);
  const vendor = vendors.find(v => po && String(v.id) === String(po.vendorId));
  const fields = [
    ['Invoice date', 'invoiceDate'], ['Invoice #', 'invoiceNumber'], ['Ship date', 'shipDate'],
    ['Carrier', 'carrier'], ['Tracking', 'tracking'], ['Created by', 'createdBy'], ['Created at', 'createdAt'],
    ['Request ID', 'requestId'],
  ];
  const value = key => typeof entry.invoice?.[key] === 'string' ? entry.invoice[key] : '';
  return (
    <article className={panel}>
      <header>
        <h3 className="break-all font-semibold">{value('poNumber') || entry.name}</h3>
        {po && <p>{vendor?.name?.name || (typeof vendor?.name === 'string' && vendor.name) || 'Unknown vendor'} · {po.status} · {formatMoney(po.totalAmount ?? purchaseOrderTotal(po.items))}</p>}
        {value('poNumber') && <p className={muted}>{entry.name}</p>}
      </header>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        {fields.filter(([, key]) => value(key)).map(([label, key]) => (
          <div key={key}><dt className={muted}>{label}</dt><dd className="break-all">{value(key)}</dd></div>
        ))}
      </dl>
      {value('pdfFile') && <div className="flex flex-wrap items-center gap-3">
        <span className="break-all">{value('pdfFile')}</span>
        {entry.previewable && <button type="button" className={secondary} onClick={() => setPreview(true)}>
          <Eye size={16} /> Preview PDF
        </button>}
      </div>}
      {preview && <PdfPreview pdf={entry.pdf} onClose={() => setPreview(false)} />}
      {blockers.length > 0 && !filed && <ul className="list-disc pl-5 text-sm text-red-700 dark:text-red-300">
        {blockers.map(reason => <li key={reason}>{reason}</li>)}
      </ul>}
      {!filed && warnings.map(message => <p key={message} className="text-sm text-amber-800 dark:text-amber-300">{message}</p>)}
      <div className="flex flex-wrap gap-3">
        {filed ? <button type="button" className={secondary} disabled={busy} onClick={() => onDecide(entry, filed, po)}>
          Finish filing in {filed}
        </button> : <>
          <button type="button" className={`${button} bg-indigo-600 text-white hover:bg-indigo-700`}
            disabled={busy || blockers.length > 0 || !po} onClick={() => onDecide(entry, 'approved', po)}>
            <Check size={16} /> Attach
          </button>
          <button type="button" className={`${secondary} text-red-700 dark:text-red-300`}
            disabled={busy || Boolean(entry.readError)} onClick={() => onDecide(entry, 'rejected', po)}>
            <X size={16} /> Reject
          </button>
        </>}
      </div>
    </article>
  );
}

export default function BotInvoicesSection({ rootHandle, orgKey, revision, refresh, readOrders, updatePOs, vendors }) {
  const [listing, setListing] = useState(null);
  const [busy, setBusy] = useState(false);
  const deciding = useRef(false);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [{ entries }, orders] = await Promise.all([listPoInvoiceFiles({ rootHandle, orgKey }), readOrders()]);
        const cards = [];
        for (const entry of entries) {
          cards.push({ entry, analysis: await reviewInvoiceEntry(entry, orders) });
        }
        if (active) setListing({ rootHandle, revision, cards });
      } catch (error) {
        if (active) setListing({ rootHandle, revision, error: error.message || 'Could not read the invoice folder.' });
      }
    }
    load();
    return () => { active = false; };
  }, [rootHandle, orgKey, revision, readOrders]);

  async function decide(entry, decision, reviewedPO) {
    if (deciding.current) return;
    deciding.current = true;
    setBusy(true);
    try {
      await decidePoInvoice({ rootHandle, orgKey, entry, decision, reviewedPO, readOrders, updatePOs, vendors });
      toast.success(`${entry.name} moved to ${decision}.`);
    } catch (error) {
      toast.error(error.message || 'Could not complete the invoice decision.');
    } finally {
      deciding.current = false;
      setBusy(false);
      refresh();
    }
  }
  const current = listing?.rootHandle === rootHandle && listing?.revision === revision ? listing : null;
  return (
    <section className="space-y-4" aria-label="Invoices to attach">
      <header className={`${panel} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <h2 className="text-xl font-bold">Invoices to attach</h2>
          <p className={`break-all ${muted}`}>{getOrganizationDocumentStoragePath(rootHandle, orgKey)}/{PO_INVOICES_FOLDER}</p>
        </div>
        <button type="button" className={secondary} disabled={busy || !current} onClick={refresh}>
          <RefreshCw size={16} /> Refresh
        </button>
      </header>
      {!current && <p role="status" className={panel}>Loading invoices…</p>}
      {current?.error && <p role="alert" className={panel}>{current.error}</p>}
      {current?.cards?.length === 0 && <p className={panel}>No invoices to attach.</p>}
      {current?.cards?.map(card => <InvoiceCard key={card.entry.name} {...card} vendors={vendors} busy={busy} onDecide={decide} />)}
    </section>
  );
}
