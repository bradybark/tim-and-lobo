import { toast } from 'sonner';
import { useInventory } from '../context/InventoryContext';
import { analyzeLoboOrderDraft, parseLoboOrderDraftText } from '../utils/botLoboOrderDrafts';
import { getOrderDraftFolderPath, listOrderDraftFiles } from '../utils/documentStorage';
import { decideOrderDraft } from '../utils/orderDraftStorage';
import { formatMoney } from '../utils/printablePurchaseOrder';
import BotDraftFolder, { DraftCard, ProblemCard } from './BotDraftFolder';

const muted = 'text-sm text-gray-600 dark:text-gray-300';
const warning = 'font-medium text-amber-800 dark:text-amber-300';

function Field({ label, children }) {
  return <div><dt className={muted}>{label}</dt><dd className="break-words">{children}</dd></div>;
}

function OrderDraftCard({ entry, context, orders, busy, onDecide }) {
  const { file, draft } = entry;
  let review;
  try {
    review = analyzeLoboOrderDraft(draft, { ...context, outgoingOrders: orders });
  } catch {
    return <ProblemCard fileName={file.name} title="Review unavailable"
      messages={['Check the customer and inventory records, then refresh to review this draft.']} />;
  }
  const { customerMatch, items, blockers, approvedOrder } = review;
  const { customer } = customerMatch;
  const missingPrices = items.some(item => item.price === null);
  return (
    <DraftCard entry={entry} busy={busy} onDecide={onDecide} approvedOrder={approvedOrder}
      canApprove={review.canApprove} blockers={blockers}>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Customer">
          {customer ? <>{customer.company} · Matched (ID {customer.id})</> :
            <span className={warning}>{draft.customerName || draft.customerId} · {customerMatch.status}</span>}
        </Field>
        <Field label="Customer PO #">{review.poNumber}</Field>
        <Field label="Date">{review.date}{!draft.date && !draft.order_date && <span className={muted}> (approval day, UTC)</span>}</Field>
        <Field label="Payment Terms">{review.paymentTerms}</Field>
      </dl>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-50 text-gray-600 dark:bg-gray-700 dark:text-gray-200">
            <tr>{['SKU', 'Inventory', 'Description', 'Qty', 'Price', 'Subtotal'].map(label => (
              <th key={label} scope="col" className="px-3 py-2">{label}</th>
            ))}</tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
            {items.map((item, index) => (
              <tr key={index}>
                <td className="px-3 py-2 font-mono">{item.sku}</td>
                <td className="px-3 py-2">{item.skuMatched ? 'Matched' : <strong className={warning}>Unmatched</strong>}</td>
                <td className="max-w-xs break-words px-3 py-2">{item.description || '—'}</td>
                <td className="px-3 py-2">{item.qty}</td>
                <td className="px-3 py-2">
                  {item.price === null ? <strong className={warning}>Missing</strong> : formatMoney(item.price)}
                  {item.fromCustomer && <span className={`block ${muted}`}>Customer pricing</span>}
                </td>
                <td className="px-3 py-2">{item.subtotal === null ? '—' : formatMoney(item.subtotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-right font-semibold">{missingPrices ? 'Total of priced lines' : 'Customer total'} · {formatMoney(review.total)}</p>
      <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Internal Shipping Cost">
          {formatMoney(draft.shippingCost ?? 0)} <span className={muted}>(not billed)</span>
        </Field>
        <Field label="Partner Pay">
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${draft.isPartnerShipping
            ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-200'
            : 'bg-gray-100 dark:bg-gray-700'}`}>{draft.isPartnerShipping ? 'Yes' : 'No'}</span>
        </Field>
        <Field label="Carrier">{draft.shippingCompany || '—'}</Field>
        <Field label="Tracking">{draft.tracking || '—'}</Field>
      </dl>
      {draft.notes?.trim() && <p className="whitespace-pre-wrap break-words"><strong>Reviewer notes</strong> · {draft.notes}</p>}
    </DraftCard>
  );
}

export default function LoboOrderDraftsView() {
  const {
    orgKey, documentStorageRootHandle: rootHandle, customers, settings, cogs,
    readOutgoingOrders: readOrders, setOutgoingOrders: updateOrders,
  } = useInventory();
  const context = { customers, settings, cogs };

  async function decide(file, _draft, decision, approvedOrder, reason) {
    const result = await decideOrderDraft({
      rootHandle, orgKey, file, decision, approvedOrder, reason, context, updateOrders, readOrders,
    });
    if (result.alreadyApproved) {
      toast.info('This request was already approved. You can move the file to approved.');
    } else if (decision === 'approved') {
      toast.success(`Order ${result.order.poNumber} is in Outgoing Orders. File moved to approved.`);
    } else {
      toast.success(`${file.name} moved to rejected.`);
    }
  }

  return (
    <BotDraftFolder rootHandle={rootHandle} orgKey={orgKey} title="Bot customer order drafts" reviewLabel="customer order drafts"
      folderPath={getOrderDraftFolderPath(rootHandle, orgKey)} listFiles={listOrderDraftFiles} parseDraft={parseLoboOrderDraftText}
      readOrders={readOrders} onDecide={decide}
      renderCard={(props, orders) => <OrderDraftCard key={props.entry.file.name} {...props} context={context} orders={orders} />} />
  );
}
