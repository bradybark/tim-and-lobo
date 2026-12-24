import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeLoboOrderDraft, appendDraftOutgoingOrder, buildOutgoingOrderFromDraft, matchCustomer,
  ORDER_DRAFT_MAX_FILE_BYTES, ORDER_DRAFT_MAX_ITEMS, parseLoboOrderDraftText, validateLoboOrderDraft,
} from '../src/utils/botLoboOrderDrafts.js';
import { createOutgoingOrderForm } from '../src/utils/outgoingOrders.js';
import { createBackorderOrder, hasBackorderedItems } from '../src/utils/backorders.js';
import { getNextInvoiceNumber } from '../src/utils/invoiceNumbers.js';

const line = { sku: 'EXAMPLE-1', description: 'Example item', qty: 2, price: 10 };
const draft = {
  schemaVersion: 1, requestId: 'example_01.a-2', org: 'lobo', createdBy: 'Example bot',
  createdAt: '2026-03-01T14:00:00-05:00', customerName: 'Example Customer',
  poNumber: 'PO-2026-0001', items: [line], notes: '',
};
const customer = {
  id: 42, company: 'Example Customer', paymentTerms: 'Net 30',
  pricingRecords: [{ sku: 'EXAMPLE-1', price: '12.50' }],
};
const context = {
  customers: [customer], settings: [{ sku: 'EXAMPLE-1' }, { sku: 'EXAMPLE-2' }],
  cogs: { 'EXAMPLE-1': 4 }, now: new Date('2026-03-03T01:00:00Z'), idBase: 500,
};
const withLine = changes => ({ items: [{ ...line, ...changes }] });

test('parses the Lobo schema with blank notes and both time zone formats', () => {
  for (const createdAt of [draft.createdAt, '2026-03-01T19:00:00.000Z']) {
    const example = { ...draft, createdAt };
    assert.deepEqual(parseLoboOrderDraftText(JSON.stringify(example)), { valid: true, errors: [], draft: example });
  }
});

test('all aliases reach review and approval, including zero unitPrice and leap day', () => {
  const { items, poNumber, ...rest } = draft;
  const input = {
    ...rest, customer_po_number: poNumber, order_date: '2024-02-29',
    lines: [{ sku: items[0].sku, qty: 1, unitPrice: 0 }],
  };
  const parsed = parseLoboOrderDraftText(JSON.stringify(input));
  assert.equal(parsed.valid, true);
  const review = analyzeLoboOrderDraft(parsed.draft, context);
  assert.equal(review.poNumber, poNumber);
  assert.equal(review.date, input.order_date);
  assert.equal(review.total, 0);
  const order = buildOutgoingOrderFromDraft(parsed.draft, context);
  assert.equal(order.date, input.order_date);
  assert.equal(order.poNumber, poNumber);
  assert.equal(order.items[0].price, 0);
  assert.equal(validateLoboOrderDraft({
    ...draft, customer_po_number: poNumber, date: input.order_date, order_date: input.order_date,
    ...withLine({ unitPrice: line.price }),
  }).valid, true);
});

const invalid = [
  ['conflicting customer PO numbers', { customer_po_number: 'PO-2026-0002' }, /poNumber.*customer_po_number/],
  ['conflicting dates', { date: '2026-03-01', order_date: '2026-03-02' }, /date.*order_date/],
  ['both line lists even when identical', { lines: draft.items }, /items.*lines/],
  ['conflicting prices', withLine({ unitPrice: 0 }), /price.*unitPrice/],
  ['missing schema', { schemaVersion: undefined }, /schemaVersion/],
  ['incorrect schema type', { schemaVersion: '1' }, /schemaVersion/],
  ['another organization', { org: 'timothy' }, /org/],
  ['short request ID', { requestId: 'short' }, /requestId/],
  ['long request ID', { requestId: 'x'.repeat(101) }, /requestId/],
  ['invalid request ID', { requestId: '_example 1' }, /requestId/],
  ['blank creator', { createdBy: ' ' }, /createdBy/],
  ['missing timestamp', { createdAt: undefined }, /createdAt/],
  ['timestamp without zone', { createdAt: '2026-03-01T12:00:00' }, /createdAt/],
  ['impossible timestamp', { createdAt: '2026-02-30T12:00:00Z' }, /createdAt/],
  ['missing customer', { customerName: undefined }, /customerId.*customerName/],
  ['blank customer', { customerName: '  ' }, /customerName/],
  ['invalid ID even with a name', { customerId: {} }, /customerId/],
  ['missing customer PO', { poNumber: undefined }, /poNumber/],
  ['blank customer PO', { poNumber: ' ' }, /poNumber/],
  ['impossible date', { date: '2026-02-29' }, /date/],
  ['bad alias date', { order_date: '03/01/2026' }, /date/],
  ['custom terms', { paymentTerms: 'Net 90' }, /paymentTerms/],
  ['untrusted order ID', { id: 500 }, /unknown field "id"/i],
  ['pre-assigned invoice', { invoiceNumber: 'EXAMPLE-1' }, /unknown field/i],
  ['missing items', { items: undefined }, /items/],
  ['empty items', { items: [] }, /items/],
  ['too many lines', { items: Array(ORDER_DRAFT_MAX_ITEMS + 1).fill(line) }, /items/],
  ['invalid line', { items: [null] }, /Item 1/],
  ['missing SKU', withLine({ sku: undefined }), /sku/],
  ['blank SKU', withLine({ sku: ' ' }), /sku/],
  ['invalid description', withLine({ description: [] }), /description/],
  ['unknown line field', withLine({ unitCost: 100 }), /unknown field "unitCost"/i],
  ['backorder', withLine({ backorderedQty: 1 }), /unknown field/i],
  ['zero quantity', withLine({ qty: 0 }), /qty/],
  ['non-numeric quantity', withLine({ qty: '2' }), /qty/],
  ['nonfinite quantity', withLine({ qty: Infinity }), /qty/],
  ['negative price', withLine({ price: -1 }), /price/],
  ['nonfinite price', withLine({ price: NaN }), /price/],
  ['string price', withLine({ price: '10' }), /price/],
  ['negative alias price', withLine({ price: undefined, unitPrice: -1 }), /price/],
  ['negative shipping cost', { shippingCost: -1 }, /shippingCost/],
  ['shipping cost coerced from text', { shippingCost: '0' }, /shippingCost/],
  ['non-boolean Partner Pay', { isPartnerShipping: 1 }, /isPartnerShipping/],
  ['invalid carrier', { shippingCompany: [] }, /shippingCompany/],
  ['invalid tracking', { tracking: 1 }, /tracking/],
  ['non-text note', { notes: null }, /notes/],
  ['oversized note', { notes: 'a'.repeat(2001) }, /notes/],
];
for (const [label, changes, pattern] of invalid) {
  test(`Lobo validation rejects ${label}`, () => {
    const input = { ...draft, ...changes };
    const result = validateLoboOrderDraft(input);
    assert.equal(result.valid, false);
    assert.match(result.errors.join(' '), pattern);
    assert.throws(() => appendDraftOutgoingOrder([], input, context), pattern);
  });
}

test('bad JSON, non-objects and files above the byte limit never return an approvable draft', () => {
  for (const value of [null, 5, [], 'invalid']) {
    assert.equal(validateLoboOrderDraft(value).valid, false);
    assert.equal(parseLoboOrderDraftText(JSON.stringify(value)).draft, null);
  }
  assert.match(parseLoboOrderDraftText('{').errors[0], /valid JSON/);
  assert.match(parseLoboOrderDraftText(null, ORDER_DRAFT_MAX_FILE_BYTES + 1).errors[0], /larger/);
  const multibyte = JSON.stringify({ ...draft, notes: 'é'.repeat(ORDER_DRAFT_MAX_FILE_BYTES / 2) });
  assert.match(parseLoboOrderDraftText(multibyte).errors[0], /larger/);
});

test('customer ID wins without falling back, and company matching trims and ignores case', () => {
  const other = { id: '7', company: 'Example Customer 2' };
  const customers = [customer, other];
  for (const [id, expected] of [['42', customer], [7, other]]) {
    const input = { ...draft, customerId: id };
    assert.equal(matchCustomer(input, customers).customer, expected);
    const order = buildOutgoingOrderFromDraft({ ...input, customerName: undefined }, { ...context, customers });
    assert.equal(order.customerId, Number(expected.id));
  }
  assert.equal(matchCustomer({ customerName: '  EXAMPLE customer ' }, customers).customer, customer);
  const absent = matchCustomer({ ...draft, customerId: 99 }, customers);
  assert.equal(absent.status, 'unmatched');
  assert.match(absent.message, /99/);
  assert.throws(() => buildOutgoingOrderFromDraft({ ...draft, customerId: 99 }, context), /99/);
  assert.equal(matchCustomer(draft, []).status, 'unmatched');
});

test('ambiguous company names and partner customers cannot be approved', () => {
  const duplicate = { id: 7, company: ' EXAMPLE CUSTOMER ' };
  const ambiguous = matchCustomer(draft, [customer, duplicate]);
  assert.equal(ambiguous.status, 'ambiguous');
  assert.match(ambiguous.message, /more than one.*customerId/i);
  const partner = { ...customer, isPartner: true };
  for (const input of [draft, { ...draft, customerId: 42 }]) {
    assert.equal(matchCustomer(input, [partner]).status, 'unmatched');
    assert.throws(() => buildOutgoingOrderFromDraft(input, { ...context, customers: [partner] }), /non-partner/);
  }
  assert.equal(matchCustomer(draft, [partner, duplicate]).customer, duplicate);
});

test('customer pricing only fills missing prices and the review labels each fallback', () => {
  const input = { ...draft, items: [
    { sku: ' EXAMPLE-1 ', qty: 0.5 }, { ...line, price: null }, { ...line, price: 0 }, line,
  ] };
  const review = analyzeLoboOrderDraft(input, context);
  assert.deepEqual(review.items.map(i => [i.price, i.fromCustomer]), [[12.5, true], [12.5, true], [0, false], [10, false]]);
  assert.equal(review.total, 51.25);
  assert.equal(review.canApprove, true);
  assert.equal(buildOutgoingOrderFromDraft(input, context).items[0].price, 12.5);
});

test('unmatched SKUs and absent or invalid customer prices block approval', () => {
  const input = { ...draft, ...withLine({ sku: 'EXAMPLE-3' }) };
  const review = analyzeLoboOrderDraft(input, context);
  assert.equal(review.items[0].skuMatched, false);
  assert.equal(review.canApprove, false);
  assert.throws(() => buildOutgoingOrderFromDraft(input, context), /SKU/);
  for (const price of [undefined, null, '', '  ', 'bad', -1, false]) {
    const customers = [{ ...customer, pricingRecords: [{ sku: line.sku, price }] }];
    const missing = { ...draft, ...withLine({ price: undefined }) };
    const blocked = analyzeLoboOrderDraft(missing, { ...context, customers });
    assert.equal(blocked.items[0].subtotal, null);
    assert.equal(blocked.canApprove, false);
    assert.throws(() => buildOutgoingOrderFromDraft(missing, { ...context, customers }), /price/);
  }
});

test('approval uses manual defaults, UTC date, customer terms and no backorders or invoice number', () => {
  const order = buildOutgoingOrderFromDraft(draft, context);
  assert.deepEqual(order, {
    id: 500, date: '2026-03-03', poNumber: draft.poNumber, invoiceNumber: '', customerId: 42, paymentTerms: 'Net 30',
    items: [{ sku: line.sku, count: 2, backorderedQty: 0, price: 10, unitCost: 4 }],
    processingFee: 0, shippingCost: 0, isPartnerShipping: false, adjustment: 0, adjustmentNote: '',
    tracking: '', shippingCompany: '', isPaid: false, filePO: null, filePOStorage: null,
    fileInvoice: null, fileInvoiceStorage: null, parentOrderId: null, rootOrderId: null,
    isBackorder: false, backorderSequence: null, backorderStatus: null,
    sourceRequestId: draft.requestId, createdBy: draft.createdBy,
  });
  assert.equal(hasBackorderedItems(order), false);
  assert.equal(getNextInvoiceNumber({ orders: [order], customer }), '001');
  assert.deepEqual(createOutgoingOrderForm(order), order);
  const noTerms = { ...context, customers: [{ ...customer, paymentTerms: '' }] };
  assert.equal(buildOutgoingOrderFromDraft(draft, noTerms).paymentTerms, 'Due on Receipt');
  for (const paymentTerms of ['Due on Receipt', 'Net 15', 'Net 30', 'Net 45', 'Net 60']) {
    assert.equal(buildOutgoingOrderFromDraft({ ...draft, paymentTerms }, context).paymentTerms, paymentTerms);
  }
});

test('internal shipping and Partner Pay leave revenue unchanged and reviewer text stays off the order', () => {
  const input = {
    ...draft, notes: 'Example review note', date: '2026-03-02', shippingCost: 3.5, isPartnerShipping: true,
    tracking: 'EXAMPLE-1', shippingCompany: 'Example Carrier', paymentTerms: 'Net 15',
    items: [line, { sku: 'EXAMPLE-2', qty: 3, price: 1 }],
  };
  const before = structuredClone({ input, context });
  const review = analyzeLoboOrderDraft(input, context);
  assert.equal(review.total, 23);
  assert.deepEqual(review.items.map(i => i.subtotal), [20, 3]);
  const order = buildOutgoingOrderFromDraft(input, context);
  const manual = {
    ...createOutgoingOrderForm({ id: 500, date: input.date }), customerId: 42, poNumber: input.poNumber,
    paymentTerms: 'Net 15', shippingCost: 3.5, isPartnerShipping: true, tracking: 'EXAMPLE-1', shippingCompany: 'Example Carrier',
    items: [
      { sku: 'EXAMPLE-1', count: 2, backorderedQty: 0, price: 10, unitCost: 4 },
      { sku: 'EXAMPLE-2', count: 3, backorderedQty: 0, price: 1, unitCost: 0 },
    ],
  };
  assert.deepEqual(order, { ...manual, sourceRequestId: input.requestId, createdBy: input.createdBy });
  assert.deepEqual({ input, context }, before);
});

test('creation skips numeric and string ID collisions and never changes existing orders', () => {
  const existing = [{ id: 500, isPaid: true, items: [line] }, { id: '501', poNumber: draft.poNumber }];
  const before = structuredClone(existing);
  const { order, outgoingOrders } = appendDraftOutgoingOrder(existing, draft, context);
  assert.equal(order.id, 502);
  assert.deepEqual(existing, before);
  assert.deepEqual(outgoingOrders, [...before, order]);
  assert.equal(outgoingOrders[0], existing[0]);
  assert.equal(outgoingOrders[1], existing[1]);
  assert.equal(analyzeLoboOrderDraft(draft, { ...context, outgoingOrders }).approvedOrder, order);
  assert.throws(() => appendDraftOutgoingOrder(outgoingOrders, draft, context), /already created/i);
  assert.throws(() => buildOutgoingOrderFromDraft(draft, { ...context, outgoingOrders }), /already created/i);
  assert.deepEqual(outgoingOrders, [...before, order]);
});

test('editing and invoicing retain provenance and a later manual backorder does not claim it', () => {
  const order = createOutgoingOrderForm(buildOutgoingOrderFromDraft(draft, context));
  const invoiced = { ...order, invoiceNumber: '001', items: [{ ...order.items[0], backorderedQty: 1 }] };
  assert.throws(() => appendDraftOutgoingOrder([invoiced], draft, context), /already created/i);
  const child = createBackorderOrder({ sourceOrder: invoiced, sequence: 1 });
  assert.equal(child.sourceRequestId, undefined);
  assert.equal(child.createdBy, undefined);
  assert.equal(invoiced.sourceRequestId, draft.requestId);
});

test('unsupported saved terms require a valid override before approval', () => {
  const custom = { ...context, customers: [{ ...customer, paymentTerms: 'Net 90' }] };
  assert.throws(() => buildOutgoingOrderFromDraft(draft, custom), /payment terms/);
  assert.equal(buildOutgoingOrderFromDraft({ ...draft, paymentTerms: 'Net 15' }, custom).paymentTerms, 'Net 15');
});
