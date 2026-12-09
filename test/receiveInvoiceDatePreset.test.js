import test from 'node:test';
import assert from 'node:assert/strict';
import { receiveInvoiceDatePreset } from '../src/utils/purchaseOrders.js';

test('receive window keeps an invoice date the PO already has', () => {
  assert.equal(receiveInvoiceDatePreset({ invoiceDate: '2026-12-08' }, '2026-12-09'), '2026-12-08');
});

test('receive window falls back to today when the PO has no invoice date', () => {
  assert.equal(receiveInvoiceDatePreset({ invoiceDate: '' }, '2026-12-09'), '2026-12-09');
  assert.equal(receiveInvoiceDatePreset({ invoiceDate: '   ' }, '2026-12-09'), '2026-12-09');
  assert.equal(receiveInvoiceDatePreset({}, '2026-12-09'), '2026-12-09');
  assert.equal(receiveInvoiceDatePreset(undefined, '2026-12-09'), '2026-12-09');
});

test('receive window default today keeps the previous UTC date preset', () => {
  const expected = new Date().toISOString().split('T')[0];
  assert.equal(receiveInvoiceDatePreset({}), expected);
});
