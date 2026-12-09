import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, FolderOpen, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { analyzePoDraft, appendDraftPurchaseOrder, DraftApprovalError, parsePoDraftText } from '../utils/botPoDrafts';
import { deletedOrderRecord } from '../utils/purchaseOrders';
import { getPoDraftFolderPath, hasDocumentStoragePermission, listPoDraftFiles, movePoDraftFile } from '../utils/documentStorage';
import BotInvoicesSection from './BotInvoicesSection';
import { formatMoney } from '../utils/printablePurchaseOrder';

const panel = 'space-y-3 rounded-lg bg-white p-4 shadow dark:bg-gray-800';
const button = 'inline-flex items-center justify-center gap-2 rounded px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50';
const secondary = `${button} border border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700`;
const muted = 'text-sm text-gray-600 dark:text-gray-300';
const warning = 'text-amber-800 dark:text-amber-300';

function parseFiles(files) {
  const firstFile = new Map();
  return files.map(file => {
    const { draft, errors } = parsePoDraftText(file.text, file.size);
    if (file.readError) return { file, errors: [file.readError] };
    if (!draft) return { file, errors };
    if (firstFile.has(draft.requestId)) {
      return { file, errors: [`Duplicate requestId "${draft.requestId}" also appears in ${firstFile.get(draft.requestId)}.`] };
    }
    firstFile.set(draft.requestId, file.name);
    return { file, draft };
  });
}

function ProblemCard({ fileName, title, messages }) {
  return (
    <article className={panel}>
      <h3 className={`flex items-center gap-2 font-semibold ${warning}`}><AlertTriangle size={16} /> {title}</h3>
      <p className="break-all">{fileName}</p>
      <ul className="list-disc pl-5 text-sm">{messages.map(message => <li key={message}>{message}</li>)}</ul>
    </article>
  );
}

function ShipToSummary({ shipTo }) {
  const cityLine = [[shipTo.city, shipTo.state].filter(Boolean).join(', '), shipTo.zip].filter(Boolean).join(' ');
  const lines = [shipTo.dropShip ? shipTo.name : '', ...shipTo.lines, cityLine, shipTo.country, shipTo.phone && `Phone ${shipTo.phone}`].filter(Boolean);
  return (
    <div>
      <p><strong>Ship To</strong> · {shipTo.dropShip ? 'Drop ship order' : 'Not a drop ship; replaces the default ship-to address'}</p>
      <address className="whitespace-pre-line break-words pl-3 text-sm not-italic">{lines.join('\n')}</address>
      <p className={muted}>Bill To stays your company address.</p>
    </div>
  );
}

function DraftCard({ entry, vendors, orders, busy, onDecide }) {
  const [reason, setReason] = useState('');
  const { file, draft, errors } = entry;
  if (errors) return <ProblemCard fileName={file.name} title="Invalid draft" messages={errors} />;

  let analysis;
  try {
    analysis = analyzePoDraft(draft, { vendors, pos: orders });
  } catch {
    return <ProblemCard fileName={file.name} title="Review unavailable"
      messages={['Check the vendor and product records, then refresh to review this draft.']} />;
  }
  const { vendorMatch, items, blockers, alreadyApproved } = analysis;
  const vendorName = vendorMatch.vendor?.name?.name ?? vendorMatch.vendor?.name;
  const vendorLabel = typeof vendorName === 'string' && vendorName ? vendorName : 'Unnamed vendor';
  const approvedPO = alreadyApproved && orders.find(po => po.sourceRequestId === draft.requestId);

  return (
    <article className={panel}>
      <header>
        <h3 className="break-all font-semibold">{file.name}</h3>
        <p className={muted}>Created by {draft.createdBy} · <time dateTime={draft.createdAt}>{draft.createdAt}</time></p>
        <p className={muted}>Request ID <code>{draft.requestId}</code></p>
      </header>
      <p>Vendor · {vendorMatch.status === 'matched' ? vendorLabel : vendorMatch.message}</p>
      {analysis.paymentTerms && <p>Payment terms · {analysis.paymentTerms}</p>}
      {analysis.shipTo && <ShipToSummary shipTo={analysis.shipTo} />}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 text-gray-600 dark:bg-gray-700 dark:text-gray-200">
            <tr>{['SKU', 'Description', 'Qty', 'Unit price', 'Vendor SKU', 'Catalog price'].map(label => (
              <th key={label} scope="col" className="px-3 py-2">{label}</th>
            ))}</tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
            {items.map((item, index) => (
              <tr key={index}>
                <td className="px-3 py-2 font-mono">{item.sku}</td>
                <td className="px-3 py-2">{typeof item.description === 'string' && item.description ? item.description : '—'}</td>
                <td className="px-3 py-2">{item.qty}</td>
                <td className="px-3 py-2">{item.missingPrice ? <strong className={warning}>MISSING</strong> : formatMoney(item.unitPrice)}</td>
                <td className="px-3 py-2">{item.skuMatched ? 'Matched' : 'Not matched'}</td>
                <td className="px-3 py-2">
                  {item.catalogPrice === null ? '—' : formatMoney(item.catalogPrice)}
                  {item.priceDiffersFromCatalog && <span className={`block ${warning}`}>Differs from draft price</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-right font-semibold">{analysis.missingPrices ? 'Total of priced lines' : 'Total'} · {formatMoney(analysis.total)}</p>
      {draft.notes && <p className="whitespace-pre-wrap break-words"><strong>Notes</strong> · {draft.notes}</p>}
      {blockers.length > 0 && (
        <div className={warning}>
          <h4 className="font-semibold">{alreadyApproved ? 'Already approved' : 'Approval blocked'}</h4>
          <ul className="list-disc pl-5 text-sm">{blockers.map(message => <li key={message}>{message}</li>)}</ul>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-3 border-t border-gray-200 pt-3 dark:border-gray-700">
        {alreadyApproved ? (
          <button type="button" className={secondary} disabled={busy} onClick={() => onDecide(file, draft, 'approved', approvedPO)}>
            <FolderOpen size={16} /> Move file to approved
          </button>
        ) : (
          <>
            <button type="button" className={`${button} bg-indigo-600 text-white hover:bg-indigo-700`}
              disabled={busy || !analysis.canApprove} onClick={() => onDecide(file, draft, 'approved')}>
              <Check size={16} /> Approve
            </button>
            <label className={`flex flex-col gap-1 sm:ml-auto ${muted}`}>
              Rejection reason (optional)
              <input className="rounded border border-gray-300 bg-white px-3 py-2 dark:border-gray-600 dark:bg-gray-700"
                value={reason} onChange={event => setReason(event.target.value)} disabled={busy} />
            </label>
            <button type="button" className={`${secondary} text-red-700 dark:text-red-300`} disabled={busy}
              onClick={() => onDecide(file, draft, 'rejected', null, reason.trim())}>
              <X size={16} /> Reject
            </button>
          </>
        )}
      </div>
    </article>
  );
}

function DraftFolder({ pos, deletedPos, readOrders, updatePOs, vendors, myCompany, documentStorageRootHandle: rootHandle, orgKey }) {
  const [revision, setRevision] = useState(0);
  const [listing, setListing] = useState(null);
  const [busy, setBusy] = useState(false);
  const decisionLock = useRef(false);
  // Another window may have committed a PO that is still absent from our props.
  const [pendingMoves, setPendingMoves] = useState(new Map());
  const refresh = () => setRevision(value => value + 1);

  useEffect(() => {
    if (!rootHandle) return;
    let active = true;
    async function load() {
      const finish = result => {
        if (active) setListing({ rootHandle, revision, ...result });
      };
      try {
        const granted = await hasDocumentStoragePermission(rootHandle, 'readwrite');
        if (!active) return;
        if (!granted) {
          finish({ status: 'disconnected' });
          return;
        }
        const { folderExists, files } = await listPoDraftFiles({ rootHandle, orgKey });
        finish({ status: 'ready', folderExists, entries: parseFiles(files) });
      } catch (error) {
        finish({ status: 'error', message: error?.message || 'Could not read the draft folder.' });
      }
    }
    load();
    return () => { active = false; };
  }, [rootHandle, orgKey, revision]);

  async function reconnect() {
    try {
      await rootHandle.requestPermission({ mode: 'readwrite' });
    } catch (error) {
      toast.error(error?.message || 'Could not reconnect the document-storage folder.');
    } finally {
      refresh();
    }
  }

  async function decide(file, draft, decision, approvedPO, reason) {
    if (decisionLock.current) return;
    decisionLock.current = true;
    setBusy(true);
    let committedPO = approvedPO;
    try {
      if (!await hasDocumentStoragePermission(rootHandle, 'readwrite')) {
        toast.warning('Reconnect the document-storage folder in Settings.');
        return;
      }
      if (decision === 'approved' && !approvedPO) {
        let created;
        let existing;
        await updatePOs((current, currentDeleted = []) => {
          // Runs against the latest committed lists, so a request approved in
          // another window is detected here and the list is left as it is. An
          // approved order that was later deleted still counts as approved.
          existing = current.find(po => po?.sourceRequestId === draft.requestId)
            || currentDeleted.map(deletedOrderRecord).find(po => po?.sourceRequestId === draft.requestId);
          if (existing) return current;
          const result = appendDraftPurchaseOrder(current, draft, { vendors, myCompany, deletedPos: currentDeleted });
          created = result.po;
          return result.pos;
        });
        if (existing) throw new DraftApprovalError('duplicate', 'A purchase order was already created from this request.', existing);
        if (!created) throw new Error('Could not verify the PO save.');
        committedPO = created;
      }
      const { requestId } = draft;
      const details = decision === 'approved'
        ? { requestId, poNumber: committedPO.poNumber, poId: committedPO.id }
        : { requestId, reason };
      await movePoDraftFile({ rootHandle, orgKey, fileName: file.name, expectedText: file.text, decision, details });
      if (decision === 'approved') {
        toast.success(`${committedPO.poNumber} is a Draft to review under Purchase Orders. File moved to approved.`);
      } else {
        toast.success(`${file.name} moved to rejected.`);
      }
    } catch (error) {
      if (error instanceof DraftApprovalError && error.code === 'duplicate') {
        committedPO = error.existingPO;
        toast.info('This request was already approved. You can move the file to approved.');
      } else if (committedPO) {
        toast.warning(`PO ${committedPO.poNumber} was created, but the file could not be moved. ${error?.message || 'Try again.'}`);
      } else {
        toast.error(error?.message || 'Could not complete the decision.');
      }
      if (committedPO) setPendingMoves(current => new Map(current).set(draft.requestId, committedPO));
    } finally {
      refresh();
      setBusy(false);
      decisionLock.current = false;
    }
  }

  const current = listing?.rootHandle === rootHandle && listing?.revision === revision ? listing : null;
  const disconnected = !rootHandle || current?.status === 'disconnected';
  let content;
  if (disconnected) {
    content = (
      <div className={panel}>
        <p>{rootHandle ? 'Reconnect' : 'Connect'} the document-storage folder in Settings to review bot PO drafts and invoices.</p>
        {rootHandle && <button type="button" className={secondary} onClick={reconnect}><FolderOpen size={16} /> Reconnect folder</button>}
      </div>
    );
  } else if (!current) {
    content = <p role="status" className={panel}>Loading drafts…</p>;
  } else if (current.status === 'error') {
    content = <p role="alert" className={panel}>{current.message}</p>;
  } else if (!current.entries.length) {
    content = <p className={panel}>{current.folderExists ? 'No drafts to review.' : 'No drafts yet. They will appear here when the po-drafts folder contains a draft.'}</p>;
  } else {
    const orders = [
      ...(Array.isArray(pos) ? pos : []),
      ...(Array.isArray(deletedPos) ? deletedPos : []).map(deletedOrderRecord),
      ...pendingMoves.values(),
    ].filter(Boolean);
    content = current.entries.map(entry => <DraftCard key={entry.file.name} entry={entry} vendors={vendors}
      orders={orders} busy={busy} onDecide={decide} />);
  }

  return (
    <div className="space-y-6 text-gray-900 dark:text-gray-100">
      <section className="space-y-4">
        <header className={`${panel} flex flex-wrap items-center justify-between gap-3`}>
          <div>
            <h2 className="text-xl font-bold">Bot PO drafts</h2>
            <p className={`break-all ${muted}`}>{getPoDraftFolderPath(rootHandle, orgKey)}</p>
          </div>
          {!disconnected && <button type="button" className={secondary} disabled={busy || !current} onClick={refresh}>
            <RefreshCw size={16} /> Refresh
          </button>}
        </header>
        {content}
      </section>
      {!disconnected && <BotInvoicesSection rootHandle={rootHandle} orgKey={orgKey} revision={revision}
        refresh={refresh} vendors={vendors} readOrders={readOrders} updatePOs={updatePOs} />}
    </div>
  );
}

export default function BotDraftsView(props) {
  return <DraftFolder key={props.orgKey} {...props} />;
}
