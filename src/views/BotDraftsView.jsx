import { useState } from 'react';
import BotDraftFolder, { DraftCard, ProblemCard } from './BotDraftFolder';
import { toast } from 'sonner';
import { analyzePoDraft, appendDraftPurchaseOrder, DraftApprovalError, parsePoDraftText } from '../utils/botPoDrafts';
import { deletedOrderRecord } from '../utils/purchaseOrders';
import { getPoDraftFolderPath, listPoDraftFiles, movePoDraftFile } from '../utils/documentStorage';
import BotInvoicesSection from './BotInvoicesSection';
import { formatMoney } from '../utils/printablePurchaseOrder';

const muted = 'text-sm text-gray-600 dark:text-gray-300';
const warning = 'text-amber-800 dark:text-amber-300';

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

function PoDraftCard({ entry, vendors, orders, busy, onDecide }) {
  const { file, draft } = entry;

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
    <DraftCard entry={entry} busy={busy} onDecide={onDecide} approvedOrder={approvedPO}
      canApprove={analysis.canApprove} blockers={blockers}>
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
    </DraftCard>
  );
}

function DraftFolder({ pos, deletedPos, readOrders, updatePOs, vendors, myCompany, documentStorageRootHandle: rootHandle, orgKey }) {
  // Another window may have committed a PO that is still absent from our props.
  const [pendingMoves, setPendingMoves] = useState(new Map());
  const orders = [
    ...(Array.isArray(pos) ? pos : []),
    ...(Array.isArray(deletedPos) ? deletedPos : []).map(deletedOrderRecord),
    ...pendingMoves.values(),
  ].filter(Boolean);

  async function decide(file, draft, decision, approvedPO, reason) {
    let committedPO = approvedPO;
    try {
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
    }
  }

  return (
    <BotDraftFolder rootHandle={rootHandle} orgKey={orgKey} title="Bot PO drafts" reviewLabel="bot PO drafts and invoices"
      folderPath={getPoDraftFolderPath(rootHandle, orgKey)} listFiles={listPoDraftFiles} parseDraft={parsePoDraftText}
      onDecide={decide} renderCard={props => <PoDraftCard key={props.entry.file.name} {...props} vendors={vendors} orders={orders} />}>
      {({ revision, refresh }) => <BotInvoicesSection rootHandle={rootHandle} orgKey={orgKey} revision={revision}
        refresh={refresh} vendors={vendors} readOrders={readOrders} updatePOs={updatePOs} />}
    </BotDraftFolder>
  );
}

export default function BotDraftsView(props) {
  return <DraftFolder key={props.orgKey} {...props} />;
}
