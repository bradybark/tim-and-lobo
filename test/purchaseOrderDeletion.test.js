import test from 'node:test';
import assert from 'node:assert/strict';
import {
  backupKeyDiffers,
  canDeletePurchaseOrder,
  deletedPurchaseOrdersFromBackup,
  describePurchaseOrderForDelete,
  getPurchaseOrderDeleteBlock,
  isDeleteConfirmationValid,
  PurchaseOrderDeleteError,
  restorePurchaseOrder,
  softDeletePurchaseOrder,
  sortDeletedPurchaseOrders,
} from '../src/utils/purchaseOrderDeletion.js';
import {
  getNextPurchaseOrderNumber,
  purchaseOrderTotal,
  usedPurchaseOrderNumbers,
} from '../src/utils/purchaseOrders.js';
import { appendDraftPurchaseOrder, analyzePoDraft, DraftApprovalError } from '../src/utils/botPoDrafts.js';
import { filterPurchaseOrderList, preparePurchaseOrdersForList } from '../src/utils/purchaseOrderFilters.js';

const vendor = { id: 7, name: 'Lift Co', poPrefix: 'LIFT-', products: [{ sku: 'A-1', description: 'Hoist', price: '10' }] };
const make = (n, extra = {}) => ({
  id: 1000 + n, poNumber: `LIFT-${String(n).padStart(3, '0')}`, vendorId: '7', orderDate: '2026-12-01',
  status: 'Draft', items: [{ id: n, sku: 'A-1', qty: 2, unitPrice: 10 }], totalAmount: 20, documents: [], ...extra,
});
const clone = (value) => JSON.parse(JSON.stringify(value));
const NOW = new Date('2026-12-08T22:00:00Z');

test('soft delete moves the untouched order into Recently deleted with a timestamp and changes nothing else', () => {
  const pos = [make(1), make(2, { status: 'Sent' }), make(3)];
  const deleted = [];
  const before = clone({ pos, deleted });
  const result = softDeletePurchaseOrder(pos, deleted, 1003, NOW);
  assert.deepEqual(result.pos.map(p => p.poNumber), ['LIFT-001', 'LIFT-002']);
  assert.equal(result.deletedPos.length, 1);
  assert.equal(result.deletedPos[0].deletedAt, '2026-12-08T22:00:00.000Z');
  assert.deepEqual(result.deletedPos[0].po, make(3));
  assert.equal(result.deletedPos[0].po, pos[2], 'the very same record is kept');
  assert.deepEqual({ pos, deleted }, before, 'inputs are not mutated');
});

test('restore puts the order back exactly as it was and empties Recently deleted', () => {
  const original = make(3, { sourceRequestId: 'req-12345678', notes: 'keep me', documents: [] });
  const { pos, deletedPos } = softDeletePurchaseOrder([make(1), original], [], original.id, NOW);
  const restored = restorePurchaseOrder(pos, deletedPos, original.id);
  assert.deepEqual(restored.po, original);
  assert.deepEqual(restored.pos.find(p => p.id === original.id), original);
  assert.deepEqual(restored.deletedPos, []);
  assert.equal(restored.pos.length, 2);
});

test('delete then restore survives a JSON round trip (as storage and backups do)', () => {
  const original = make(5, { sourceRequestId: 'req-abcdefgh' });
  const deleted = softDeletePurchaseOrder([original], [], original.id, NOW);
  const stored = JSON.parse(JSON.stringify({ pos: deleted.pos, deletedPos: deleted.deletedPos }));
  const restored = restorePurchaseOrder(stored.pos, stored.deletedPos, original.id);
  assert.deepEqual(restored.pos, [original]);
});

test('a missing order, an order already in Recently deleted, and a repeated delete change nothing', () => {
  const pos = [make(1)];
  assert.throws(() => softDeletePurchaseOrder(pos, [], 999, NOW), error => error instanceof PurchaseOrderDeleteError && error.code === 'not-found');
  const once = softDeletePurchaseOrder(pos, [], 1001, NOW);
  assert.throws(() => softDeletePurchaseOrder(once.pos, once.deletedPos, 1001, NOW), { code: 'not-found' });
  // An id present in both lists (only possible after an odd import) is never overwritten.
  assert.throws(() => softDeletePurchaseOrder(pos, once.deletedPos, 1001, NOW), { code: 'id-conflict' });
  assert.throws(() => restorePurchaseOrder([], [], 1001), { code: 'not-found' });
});

test('restore refuses to create a duplicate id or a duplicate PO number', () => {
  const deleted = softDeletePurchaseOrder([make(1)], [], 1001, NOW).deletedPos;
  assert.throws(() => restorePurchaseOrder([make(1)], deleted, 1001), { code: 'id-conflict' });
  assert.throws(() => restorePurchaseOrder([make(9, { poNumber: 'lift-001' })], deleted, 1001), { code: 'number-conflict' });
  assert.equal(deleted.length, 1, 'the deleted record is still there after a refused restore');
});

test('only open Draft or Sent orders without invoices can be deleted', () => {
  assert.equal(canDeletePurchaseOrder(make(1)), true);
  assert.equal(canDeletePurchaseOrder(make(1, { status: 'Sent' })), true);
  assert.equal(canDeletePurchaseOrder(make(1, { status: 'Sent', poNumber: 'LIFT-001-BO' })), true);
  for (const status of ['Received', 'Paid', '', undefined, 'Weird']) {
    assert.equal(canDeletePurchaseOrder(make(1, { status })), false, `status ${status}`);
  }
  assert.match(getPurchaseOrderDeleteBlock(make(1, { status: 'Received' })), /Received and Paid orders keep their invoice/);
  assert.equal(canDeletePurchaseOrder(make(1, { invoiceDate: '2026-12-02' })), false);
  assert.equal(canDeletePurchaseOrder(make(1, { documents: [{ name: 'inv.pdf' }] })), false);
  assert.throws(() => softDeletePurchaseOrder([make(1, { status: 'Received' })], [], 1001, NOW), { code: 'blocked' });
  assert.match(getPurchaseOrderDeleteBlock(null), /could not be found/);
});

test('the confirm text must be the exact PO number', () => {
  const po = make(37);
  assert.equal(isDeleteConfirmationValid(po, 'LIFT-037'), true);
  assert.equal(isDeleteConfirmationValid(po, '  LIFT-037 '), true);
  for (const typed of ['', 'LIFT-03', 'LIFT-0377', 'lift-037', 'LIFT 037', 'LIFT-038', undefined, null]) {
    assert.equal(isDeleteConfirmationValid(po, typed), false, `typed ${typed}`);
  }
  assert.equal(isDeleteConfirmationValid({ poNumber: '' }, ''), false, 'an order without a number can never be confirmed by typing nothing');
});

test('the dialog summary shows number, vendor, date, status, line count and total', () => {
  assert.deepEqual(describePurchaseOrderForDelete(make(37, { totalAmount: undefined }), 'Lift Co'), {
    poNumber: 'LIFT-037', vendorName: 'Lift Co', orderDate: '2026-12-01', status: 'Draft', lineCount: 1, total: 20,
  });
  assert.equal(describePurchaseOrderForDelete(make(1, { totalAmount: 99 }), 'x').total, 99);
});

test('deleted orders are excluded from totals, the list and the filters, and return when restored', () => {
  const pos = [make(1), make(2), make(3)];
  const { pos: active, deletedPos } = softDeletePurchaseOrder(pos, [], 1003, NOW);
  const rows = preparePurchaseOrdersForList(active, [vendor]);
  assert.deepEqual(filterPurchaseOrderList(rows, { view: 'all' }).map(r => r.poNumber), ['LIFT-001', 'LIFT-002']);
  assert.deepEqual(filterPurchaseOrderList(rows, { search: 'LIFT-003' }), []);
  assert.equal(active.reduce((sum, po) => sum + purchaseOrderTotal(po.items), 0), 40);
  assert.equal(active.length, 2);
  const back = restorePurchaseOrder(active, deletedPos, 1003).pos;
  assert.equal(back.reduce((sum, po) => sum + purchaseOrderTotal(po.items), 0), 60);
});

test('numbering never reuses a number held by a deleted order, including the latest one', () => {
  const vendors = [vendor];
  const pos = [make(1), make(2), make(3)];
  assert.equal(getNextPurchaseOrderNumber({ vendors, pos, vendorId: '7' }), 'LIFT-004');
  // Delete the latest: without the guard the count would drop to 2 and hand out LIFT-003 again.
  const { pos: active, deletedPos } = softDeletePurchaseOrder(pos, [], 1003, NOW);
  assert.equal(getNextPurchaseOrderNumber({ vendors, pos: active, vendorId: '7' }), 'LIFT-003', 'active list alone would reuse it');
  assert.equal(getNextPurchaseOrderNumber({ vendors, pos: active, deletedPos, vendorId: '7' }), 'LIFT-004');
  // Restoring then has no clash with the newly numbered order.
  const created = { ...make(4), poNumber: 'LIFT-004' };
  const restored = restorePurchaseOrder([...active, created], deletedPos, 1003).pos;
  assert.deepEqual(restored.map(p => p.poNumber), ['LIFT-001', 'LIFT-002', 'LIFT-004', 'LIFT-003']);
  assert.equal(new Set(restored.map(p => p.poNumber)).size, restored.length);
});

test('numbering also skips numbers held by active orders after a middle order is deleted', () => {
  const vendors = [vendor];
  const pos = [make(1), make(2), make(3)];
  const { pos: active, deletedPos } = softDeletePurchaseOrder(pos, [], 1001, NOW); // delete LIFT-001
  // count of active = 2 -> naive next would be LIFT-003, which is taken.
  assert.equal(getNextPurchaseOrderNumber({ vendors, pos: active, deletedPos, vendorId: '7' }), 'LIFT-004');
});

test('generic (no prefix) numbering skips deleted numbers too, and untouched inputs behave as before', () => {
  const vendors = [{ id: 9 }];
  const pos = [{ vendorId: 9, poNumber: 'PO-2031-001' }, { vendorId: 9, poNumber: 'PO-2031-002' }];
  assert.equal(getNextPurchaseOrderNumber({ vendors, pos, vendorId: '9', year: 2031 }), 'PO-2031-003');
  const deletedPos = [{ deletedAt: 'x', po: { vendorId: 9, poNumber: 'PO-2031-003' } }];
  assert.equal(getNextPurchaseOrderNumber({ vendors, pos, deletedPos, vendorId: '9', year: 2031 }), 'PO-2031-004');
  assert.deepEqual([...usedPurchaseOrderNumbers(pos, deletedPos)].sort(), ['po-2031-001', 'po-2031-002', 'po-2031-003']);
  assert.equal(getNextPurchaseOrderNumber({ vendors, pos: [], deletedPos: undefined, vendorId: '9', year: 2031 }), 'PO-2031-001');
});

// --- Bot drafts interplay ---------------------------------------------------
const draft = {
  schemaVersion: 1, requestId: 'req-abcdefgh', org: 'timothy', createdBy: 'Stock bot',
  createdAt: '2026-12-01T10:00:00-05:00', vendorName: 'Lift Co', items: [{ sku: 'A-1', qty: 1, unitPrice: 10 }],
};
const ctx = { vendors: [vendor], myCompany: {}, now: new Date('2026-12-08T12:00:00Z'), idBase: 5000 };

test('a bot PO that was approved and then deleted cannot be approved a second time', () => {
  const approved = appendDraftPurchaseOrder([make(1)], draft, ctx);
  assert.equal(approved.po.poNumber, 'LIFT-002');
  assert.equal(approved.po.sourceRequestId, 'req-abcdefgh');
  const { pos, deletedPos } = softDeletePurchaseOrder(approved.pos, [], approved.po.id, NOW);
  // The guard sees the deleted order, so nothing new is created ...
  assert.throws(() => appendDraftPurchaseOrder(pos, draft, { ...ctx, deletedPos }),
    error => error instanceof DraftApprovalError && error.code === 'duplicate' && error.existingPO.id === approved.po.id);
  // ... and the draft card reports it as already approved.
  const analysis = analyzePoDraft(draft, { vendors: [vendor], pos: [...pos, ...deletedPos.map(entry => entry.po)] });
  assert.equal(analysis.alreadyApproved, true);
  assert.equal(analysis.canApprove, false);
  // Restoring brings the same sourceRequestId back, so the guard still holds.
  const restored = restorePurchaseOrder(pos, deletedPos, approved.po.id);
  assert.throws(() => appendDraftPurchaseOrder(restored.pos, draft, { ...ctx, deletedPos: restored.deletedPos }), { code: 'duplicate' });
});

test('a new bot PO is numbered past a deleted order', () => {
  const { pos, deletedPos } = softDeletePurchaseOrder([make(1), make(2)], [], 1002, NOW);
  const other = { ...draft, requestId: 'req-zzzzzzzz' };
  const created = appendDraftPurchaseOrder(pos, other, { ...ctx, deletedPos });
  assert.equal(created.po.poNumber, 'LIFT-003');
});

// --- Backup / Cloud Sync ----------------------------------------------------
test('the deleted list rides through a backup file and comes back on import', () => {
  const deleted = softDeletePurchaseOrder([make(1), make(2)], [], 1002, NOW);
  const payload = { version: 2, orgKey: 'timothy', pos: deleted.pos, deletedPOs: deleted.deletedPos };
  const file = JSON.parse(JSON.stringify(payload));
  assert.deepEqual(deletedPurchaseOrdersFromBackup(file, [], false), deleted.deletedPos);
  assert.deepEqual(deletedPurchaseOrdersFromBackup(file, [], true), deleted.deletedPos);
  // Importing into a browser that has a deleted order replaces it with the file's list.
  assert.deepEqual(deletedPurchaseOrdersFromBackup(file, [{ deletedAt: 'a', po: make(8) }], false), deleted.deletedPos);
});

test('old backups without the key, and empty lists, never wipe existing deleted orders', () => {
  const current = [{ deletedAt: 'a', po: make(8) }];
  assert.equal(deletedPurchaseOrdersFromBackup({ pos: [] }, current, false), undefined);
  assert.equal(deletedPurchaseOrdersFromBackup({ pos: [] }, current, true), undefined, 'even a forced import of an old backup keeps them');
  assert.equal(deletedPurchaseOrdersFromBackup({ deletedPOs: [] }, current, false), undefined);
  assert.deepEqual(deletedPurchaseOrdersFromBackup({ deletedPOs: [] }, current, true), []);
  assert.equal(deletedPurchaseOrdersFromBackup({ deletedPOs: 'junk' }, current, true), undefined);
  assert.equal(deletedPurchaseOrdersFromBackup(null, current, true), undefined);
  assert.deepEqual(deletedPurchaseOrdersFromBackup({ deletedPOs: [] }, [], false), []);
});

test('a Cloud Sync file from before this feature does not look like a conflict', () => {
  const contents = { pos: [make(1)], deletedPOs: [] };
  assert.equal(backupKeyDiffers({ pos: [make(1)] }, contents, 'deletedPOs'), false);
  assert.equal(backupKeyDiffers({ pos: [make(1)] }, contents, 'pos'), false);
  assert.equal(backupKeyDiffers({ pos: [] }, contents, 'pos'), true, 'other keys keep their strict comparison');
  assert.equal(backupKeyDiffers({ pos: [], deletedPOs: [{ deletedAt: 'a', po: make(2) }] }, contents, 'deletedPOs'), true);
  assert.equal(backupKeyDiffers({ deletedPOs: contents.deletedPOs }, contents, 'deletedPOs'), false);
  assert.equal(backupKeyDiffers({ vendors: undefined }, { vendors: undefined }, 'vendors'), false);
});

test('Recently deleted lists newest first', () => {
  const a = { deletedAt: '2026-12-01T00:00:00.000Z', po: make(1) };
  const b = { deletedAt: '2026-12-05T00:00:00.000Z', po: make(2) };
  assert.deepEqual(sortDeletedPurchaseOrders([a, b]), [b, a]);
  assert.deepEqual(sortDeletedPurchaseOrders(undefined), []);
});
