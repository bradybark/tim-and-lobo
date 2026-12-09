// Shared purchase-order construction used by the manual "new PO" form and by
// approved bot drafts, so both paths always produce the same record shape.

const todayIso = () => new Date().toISOString().split('T')[0];

// The fields a brand-new Timothy's Toolbox PO starts with. Ship To and Bill To
// are pre-filled from the company profile, exactly as the manual form does.
export function createBlankPurchaseOrder(myCompany, orderDate = todayIso()) {
  return {
    poNumber: '',
    vendorId: '',
    orderDate,
    items: [],
    notes: '',
    status: 'Draft',
    termType: 'Due on Receipt',
    termDays: 0,
    isDropShip: false,
    dropShipRecipient: '',
    shipAddress: myCompany?.address1 || '',
    shipAddress2: myCompany?.address2 || '',
    shipCity: myCompany?.city || '',
    shipState: myCompany?.state || '',
    shipZip: myCompany?.zip || '',
    billAddress: myCompany?.address1 || '',
    billAddress2: myCompany?.address2 || '',
    billCity: myCompany?.city || '',
    billState: myCompany?.state || '',
    billZip: myCompany?.zip || '',
  };
}

// Soft-deleted orders are stored as { deletedAt, po }. Older or hand-edited data
// may hold the bare order, so read both shapes.
export const deletedOrderRecord = (entry) => (entry && typeof entry === 'object' && entry.po && typeof entry.po === 'object' ? entry.po : entry);

const numberKey = (value) => String(value ?? '').trim().toLocaleLowerCase();

// Every PO number that is taken, including numbers held by Recently deleted
// orders, so a deleted order's number is never handed out again.
export function usedPurchaseOrderNumbers(pos, deletedPos) {
  const used = new Set();
  for (const order of [...(pos || []), ...(deletedPos || []).map(deletedOrderRecord)]) {
    const key = numberKey(order?.poNumber);
    if (key) used.add(key);
  }
  return used;
}

// Next PO number for a vendor: the vendor's prefix plus a 3-digit counter, or a
// generic PO-<year>-<n> number when the vendor has no prefix. The counter starts
// from the number of active orders (as it always has) and then skips any number
// that is already used by an active or recently deleted order.
export function getNextPurchaseOrderNumber({ vendors, pos, deletedPos = [], vendorId, year = new Date().getFullYear() }) {
  const vendor = (vendors || []).find(v => v.id == vendorId);
  const prefix = vendor?.poPrefix || '';
  const used = usedPurchaseOrderNumbers(pos, deletedPos);
  let counter;
  let format;
  if (prefix) {
    counter = (pos || []).filter(p => p.vendorId == vendorId && p.poNumber?.startsWith(prefix)).length + 1;
    format = (n) => `${prefix}${String(n).padStart(3, '0')}`;
  } else {
    counter = (pos || []).length + 1;
    format = (n) => `PO-${year}-${String(n).padStart(3, '0')}`;
  }
  while (used.has(numberKey(format(counter)))) counter++;
  return format(counter);
}

export const purchaseOrderTotal = (items) =>
  (items || []).reduce((sum, item) => sum + (item.qty * item.unitPrice), 0);

// The record the PO form stores when Save is pressed on a new order.
export function finalizeNewPurchaseOrder(newPO, id = Date.now()) {
  return {
    ...newPO,
    id: newPO.id || id,
    totalAmount: purchaseOrderTotal(newPO.items),
    documents: newPO.documents || [],
  };
}
