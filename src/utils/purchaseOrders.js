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

// Next PO number for a vendor: the vendor's prefix plus a 3-digit counter, or a
// generic PO-<year>-<n> number when the vendor has no prefix.
export function getNextPurchaseOrderNumber({ vendors, pos, vendorId, year = new Date().getFullYear() }) {
  const vendor = (vendors || []).find(v => v.id == vendorId);
  const prefix = vendor?.poPrefix || '';
  if (prefix) {
    const existingCount = (pos || []).filter(p => p.vendorId == vendorId && p.poNumber?.startsWith(prefix)).length;
    return `${prefix}${String(existingCount + 1).padStart(3, '0')}`;
  }
  return `PO-${year}-${String((pos || []).length + 1).padStart(3, '0')}`;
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
