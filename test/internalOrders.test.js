import assert from 'node:assert/strict';
import test from 'node:test';
import { addInvoiceCredit, getCreditRecipients, summarizeInternalOrders, unpaidInvoicesForMonth } from '../src/utils/internalOrders.js';

const sale = { id: 1, customerId: 7, date: '2026-11-03', sku: 'A', count: 3, price: 20, unitCost: 5 };
const credit = { id: 'c1', type: 'credit', customerId: 7, date: '2026-11-17', memo: 'Price correction', amount: 10.25 };
const invoice = { id: 'I1', customerId: '7', date: '2026-12-02', orderIds: [1], items: summarizeInternalOrders([sale]).items, total: 60 };

test('offers both recipients on a new account and reuses existing customer IDs', () => {
  const timothy = { id: 7, company: 'Timothy’s Toolbox' };
  const trackside = { id: 8, company: 'Trackside Tools' };
  assert.deepEqual(getCreditRecipients([timothy]), [{ company: 'Trackside' }, timothy]);
  assert.deepEqual(getCreditRecipients([timothy, { id: 9, company: 'Other' }, trackside]), [trackside, timothy]);
});

test('each dated credit reduces the balance without changing product quantities or costs', () => {
  const secondCredit = { ...credit, id: 'c2', amount: 5 };
  const summary = summarizeInternalOrders([sale, credit, secondCredit]);
  assert.equal(summary.totalOwed, 44.75);
  assert.equal(summary.totalProfit, 29.75);
  assert.equal(summary.items[0].count, 3);
  assert.deepEqual(summary.items.slice(1).map(item => [item.date, item.memo, item.revenue]), [
    ['2026-11-17', 'Price correction', -10.25], ['2026-11-17', 'Price correction', -5],
  ]);
  assert.equal(summarizeInternalOrders([credit]).totalOwed, -10.25);
});

test('matches unpaid internal invoices by customer and billing month, including older invoices issued later', () => {
  const dated = { ...invoice, id: 'I2', billingMonth: '2026-11' };
  const candidates = [invoice, dated, { ...invoice, isPaid: true }, { ...invoice, customerId: 8 },
    { ...invoice, billingMonth: '2026-10' }, { id: 'external', customerId: 7, date: credit.date }];
  assert.deepEqual(unpaidInvoicesForMonth(candidates, [sale], credit.customerId, credit.date), [invoice, dated]);
});

test('applying a credit updates the invoice snapshot once and preserves its original sale', () => {
  const updated = addInvoiceCredit(invoice, credit);
  assert.equal(updated.total, 49.75);
  assert.equal(updated.billingMonth, '2026-11');
  assert.deepEqual(updated.orderIds, [1, 'c1']);
  assert.deepEqual(updated.items, summarizeInternalOrders([sale, credit]).items);
  assert.equal(addInvoiceCredit(updated, credit), updated);
  assert.equal(addInvoiceCredit({ ...invoice, isPaid: true }, credit).total, 60);
  assert.equal(invoice.total, 60);
});
