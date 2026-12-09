// Safe, reversible deletion of Timothy's Toolbox purchase orders.
//
// "Deleting" never destroys anything: the untouched order moves from the active
// list into a separate Recently deleted list ({ deletedAt, po }) and can be
// restored exactly as it was. Both lists are always changed together, so an
// order is in exactly one of them. Everything here is pure (no storage, no UI).
import { deletedOrderRecord, purchaseOrderTotal } from './purchaseOrders.js';

// Only orders that are still open can be deleted. Received and Paid orders carry
// invoices, due dates and payment history (and may have spawned a backorder), so
// they are protected. Any order with an invoice attached is protected as well.
const DELETABLE_STATUSES = new Set(['Draft', 'Sent']);

export class PurchaseOrderDeleteError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PurchaseOrderDeleteError';
    this.code = code;
  }
}

const sameId = (a, b) => a != null && b != null && String(a) === String(b);

export function getPurchaseOrderDeleteBlock(po) {
  if (!po) return 'This order could not be found.';
  if (!DELETABLE_STATUSES.has(po.status)) {
    return `${po.poNumber || 'This order'} is marked ${po.status || 'without a status'}. Only Draft or Sent orders can be deleted. Received and Paid orders keep their invoice and payment records.`;
  }
  if (po.invoiceDate || (Array.isArray(po.documents) && po.documents.length > 0)) {
    return `${po.poNumber || 'This order'} has an invoice attached, so it cannot be deleted.`;
  }
  return '';
}

export const canDeletePurchaseOrder = (po) => !getPurchaseOrderDeleteBlock(po);

// The confirm button unlocks only when the typed text is the PO number itself
// (surrounding spaces are ignored; letters must match exactly).
export function isDeleteConfirmationValid(po, typed) {
  const number = String(po?.poNumber ?? '');
  return number.trim() !== '' && String(typed ?? '').trim() === number.trim();
}

// What the confirm dialog shows.
export function describePurchaseOrderForDelete(po, vendorName = '') {
  return {
    poNumber: po?.poNumber || '',
    vendorName,
    orderDate: po?.orderDate || '',
    status: po?.status || '',
    lineCount: Array.isArray(po?.items) ? po.items.length : 0,
    total: typeof po?.totalAmount === 'number' ? po.totalAmount : purchaseOrderTotal(po?.items),
  };
}

const asList = (value) => (Array.isArray(value) ? value : []);

// Moves one order into Recently deleted. Returns new lists and leaves the inputs
// untouched. Throws PurchaseOrderDeleteError for a missing or protected order.
export function softDeletePurchaseOrder(pos, deletedPos, id, now = new Date()) {
  const active = asList(pos);
  const deleted = asList(deletedPos);
  const po = active.find(order => sameId(order?.id, id));
  if (!po) throw new PurchaseOrderDeleteError('not-found', 'That order is no longer in the list, so nothing was deleted.');
  const block = getPurchaseOrderDeleteBlock(po);
  if (block) throw new PurchaseOrderDeleteError('blocked', block);
  // Never overwrite an existing Recently deleted record (it could only be there
  // after an odd import); stop and let the owner look at it instead.
  if (deleted.some(item => sameId(deletedOrderRecord(item)?.id, id))) {
    throw new PurchaseOrderDeleteError('id-conflict', `A copy of ${po.poNumber || 'this order'} is already in Recently deleted, so nothing was changed.`);
  }
  const entry = { deletedAt: now.toISOString(), po };
  return {
    pos: active.filter(order => order !== po),
    deletedPos: [...deleted, entry],
    entry,
  };
}

// Puts a deleted order back exactly as it was. Refuses (changing nothing) if an
// active order already has the same id or PO number, so no duplicates appear.
export function restorePurchaseOrder(pos, deletedPos, id) {
  const active = asList(pos);
  const deleted = asList(deletedPos);
  const entry = deleted.find(item => sameId(deletedOrderRecord(item)?.id, id));
  if (!entry) throw new PurchaseOrderDeleteError('not-found', 'That order is no longer in Recently deleted.');
  const po = deletedOrderRecord(entry);
  if (active.some(order => sameId(order?.id, po.id))) {
    throw new PurchaseOrderDeleteError('id-conflict', `An active order with the same record already exists, so ${po.poNumber || 'this order'} was not restored.`);
  }
  const number = String(po.poNumber ?? '').trim().toLocaleLowerCase();
  if (number && active.some(order => String(order?.poNumber ?? '').trim().toLocaleLowerCase() === number)) {
    throw new PurchaseOrderDeleteError('number-conflict', `Another active order already uses ${po.poNumber}. Change that order's number first, then restore this one.`);
  }
  return {
    pos: [...active, po],
    deletedPos: deleted.filter(item => item !== entry),
    po,
  };
}

// Newest deletions first, for the Recently deleted list.
export function sortDeletedPurchaseOrders(deletedPos) {
  return [...asList(deletedPos)].sort((a, b) => String(b?.deletedAt ?? '').localeCompare(String(a?.deletedAt ?? '')));
}

// ---- Backup / Cloud Sync helpers -------------------------------------------
export const DELETED_POS_BACKUP_KEY = 'deletedPOs';

export function purchaseOrderBackupFields(pos, deletedPos) {
  return { pos, [DELETED_POS_BACKUP_KEY]: deletedPos };
}

export function purchaseOrdersFromBackup(backup, current, forceOverwrite = false) {
  const orders = backup?.pos;
  if (!Array.isArray(orders) || (!forceOverwrite && !orders.length && asList(current).length)) return undefined;
  return orders;
}

// Which value import should apply for deletedPOs, or undefined to change nothing.
// Mirrors the other lists: a backup without the key (any backup made before this
// feature) is ignored, and an empty list never wipes existing entries unless the
// user forces an overwrite.
export function deletedPurchaseOrdersFromBackup(backup, current, forceOverwrite = false) {
  const fromFile = backup?.[DELETED_POS_BACKUP_KEY];
  if (!Array.isArray(fromFile)) return undefined;
  if (!forceOverwrite && fromFile.length === 0 && asList(current).length > 0) return undefined;
  return fromFile;
}

// Used when linking a Cloud Sync file: true when the file and the browser really
// differ for this key. A file written before this feature has no deletedPOs key,
// which is the same as an empty list, so it must not look like a conflict.
export function backupKeyDiffers(backup, contents, key) {
  let fileValue = backup?.[key];
  if (key === DELETED_POS_BACKUP_KEY && fileValue === undefined) fileValue = [];
  return JSON.stringify(fileValue) !== JSON.stringify(contents?.[key]);
}
