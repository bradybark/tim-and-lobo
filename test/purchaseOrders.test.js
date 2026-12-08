import test from 'node:test';
import assert from 'node:assert/strict';
import { createBlankPurchaseOrder, finalizeNewPurchaseOrder, getNextPurchaseOrderNumber } from '../src/utils/purchaseOrders.js';

test('blank POs use the original new-order fields and default both addresses from the profile', () => {
  const orderDate = '2026-06-12';
  const company = { address1: '25 Front St', address2: 'Unit 3', city: 'Troy', state: 'NY', zip: '12180' };
  const blank = {
    poNumber: '', vendorId: '', orderDate, items: [], notes: '', status: 'Draft',
    termType: 'Due on Receipt', termDays: 0, isDropShip: false, dropShipRecipient: '',
    shipAddress: '', shipAddress2: '', shipCity: '', shipState: '', shipZip: '',
    billAddress: '', billAddress2: '', billCity: '', billState: '', billZip: '',
  };
  assert.deepEqual(createBlankPurchaseOrder(undefined, orderDate), blank);
  assert.deepEqual(createBlankPurchaseOrder(company, orderDate), {
    ...blank,
    shipAddress: '25 Front St', shipAddress2: 'Unit 3', shipCity: 'Troy', shipState: 'NY', shipZip: '12180',
    billAddress: '25 Front St', billAddress2: 'Unit 3', billCity: 'Troy', billState: 'NY', billZip: '12180',
  });
});

test('numbers prefixed orders by vendor and prefix, and generic orders by overall count', () => {
  const vendors = [{ id: 8, poPrefix: 'ACM-' }, { id: 9 }];
  const pos = [
    { vendorId: 8, poNumber: 'ACM-001' }, { vendorId: '8', poNumber: 'ACM-002' },
    { vendorId: 8, poNumber: 'OLD-001' }, { vendorId: 9, poNumber: 'ACM-001' },
  ];
  const options = { vendors, pos, year: 2031 };
  assert.equal(getNextPurchaseOrderNumber({ ...options, vendorId: '8' }), 'ACM-003');
  assert.equal(getNextPurchaseOrderNumber({ ...options, vendorId: '9' }), 'PO-2031-005');
  assert.equal(getNextPurchaseOrderNumber({ ...options, pos: [], vendorId: '8' }), 'ACM-001');
});

test('finalization keeps existing IDs and documents and fills them on a new order', () => {
  const order = { items: [{ qty: 2, unitPrice: 3.5 }, { qty: 5, unitPrice: 1 }], notes: 'Keep' };
  assert.deepEqual(finalizeNewPurchaseOrder(order, 31), { ...order, id: 31, totalAmount: 12, documents: [] });
  const existing = { ...order, id: 24, documents: [{ name: 'invoice.pdf' }], totalAmount: 2 };
  assert.deepEqual(finalizeNewPurchaseOrder(existing, 31), { ...existing, totalAmount: 12 });
  assert.deepEqual(finalizeNewPurchaseOrder({ ...order, id: 24 }, 31),
    { ...order, id: 24, totalAmount: 12, documents: [] });
});
