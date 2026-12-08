import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzePoDraft,
  appendDraftPurchaseOrder,
  buildPurchaseOrderFromDraft,
  DraftApprovalError,
  matchItems,
  matchVendor,
  parsePoDraftText,
  PO_DRAFT_MAX_FILE_BYTES,
  PO_DRAFT_MAX_ITEMS,
  validatePoDraft,
} from '../src/utils/botPoDrafts.js';
import { createBlankPurchaseOrder, finalizeNewPurchaseOrder } from '../src/utils/purchaseOrders.js';

const line = { sku: 'bit-1', description: 'Drill bit', qty: 3, unitPrice: 2.25 };
const draft = {
  schemaVersion: 1, requestId: 'restock_01.a-2', org: 'timothy',
  createdBy: 'Stock bot', createdAt: '2026-04-01T13:30:00-04:00',
  vendorName: 'ACME', items: [line], notes: 'Restock the bins.',
};
const vendor = { id: 42, name: { name: 'Acme' }, poPrefix: 'ACM-', products: [
  { sku: 'BIT-1', description: 'Catalog drill bit', price: '2.50' },
] };
const myCompany = { address1: '12 Main St', address2: 'Suite 8', city: 'Albany', state: 'NY', zip: '12207' };
const context = { vendors: [vendor], myCompany, now: new Date('2026-04-02T12:00:00Z'), idBase: 500 };
const withLine = changes => ({ items: [{ ...line, ...changes }] });

test('validates a draft with a named vendor and permits an unpriced line for review', () => {
  assert.deepEqual(validatePoDraft(draft), { valid: true, errors: [] });
  assert.deepEqual(validatePoDraft({
    ...draft, vendorName: undefined, vendorId: 42, orderDate: '2024-02-29',
    items: [{ sku: 'A', qty: 0.5, unitPrice: null }, { sku: 'B', qty: 1 }, { ...line, unitPrice: 0 }],
  }), { valid: true, errors: [] });
});

const invalidCases = [
  ['schema version', { schemaVersion: '1' }, /schemaVersion/],
  ['short request ID', { requestId: 'short' }, /requestId/],
  ['long request ID', { requestId: 'x'.repeat(101) }, /requestId/],
  ['request ID starting with punctuation', { requestId: '.request-1' }, /requestId/],
  ['request ID with a space', { requestId: 'request 1' }, /requestId/],
  ['organization', { org: 'lobo' }, /org/],
  ['empty bot name', { createdBy: '   ' }, /createdBy/],
  ['long bot name', { createdBy: 'a'.repeat(101) }, /createdBy/],
  ['invalid timestamp', { createdAt: 'yesterday' }, /createdAt/],
  ['timestamp without zone', { createdAt: '2026-04-01T13:30:00' }, /createdAt/],
  ['missing vendor', { vendorName: undefined }, /vendorId and\/or vendorName/],
  ['invalid vendor ID type', { vendorId: {} }, /vendorId/],
  ['blank vendor name', { vendorName: ' ' }, /vendorName/],
  ['long vendor name', { vendorName: 'a'.repeat(201) }, /vendorName/],
  ['unknown top-level field', { status: 'Paid' }, /unknown field "status"/i],
  ['unknown item field', withLine({ discount: 0 }), /item 1: unknown field "discount"/i],
  ['missing list', { items: null }, /items/],
  ['empty list', { items: [] }, /items/],
  ['too many lines', { items: Array(PO_DRAFT_MAX_ITEMS + 1).fill(line) }, /items/],
  ['non-object line', { items: [null] }, /item 1.*object/i],
  ['empty SKU', withLine({ sku: ' ' }), /item 1.*sku/i],
  ['long SKU', withLine({ sku: 'a'.repeat(65) }), /item 1.*sku/i],
  ['invalid description', withLine({ description: 5 }), /item 1.*description/i],
  ['long description', withLine({ description: 'a'.repeat(501) }), /item 1.*description/i],
  ['zero quantity', withLine({ qty: 0 }), /item 1.*qty/i],
  ['negative quantity', withLine({ qty: -1 }), /item 1.*qty/i],
  ['NaN quantity', withLine({ qty: NaN }), /item 1.*qty/i],
  ['string quantity', withLine({ qty: '2' }), /item 1.*qty/i],
  ['excessive quantity', withLine({ qty: 1_000_001 }), /item 1.*qty/i],
  ['negative price', withLine({ unitPrice: -0.01 }), /item 1.*unitPrice/i],
  ['string price', withLine({ unitPrice: '1.00' }), /item 1.*unitPrice/i],
  ['excessive price', withLine({ unitPrice: 1_000_001 }), /item 1.*unitPrice/i],
  ['impossible order date', { orderDate: '2026-02-30' }, /orderDate/],
  ['non-text notes', { notes: [] }, /notes/],
  ['long notes', { notes: 'a'.repeat(2001) }, /notes/],
];
for (const [label, changes, expectedError] of invalidCases) {
  test(`validation rejects ${label}`, () => {
    const result = validatePoDraft({ ...draft, ...changes });
    assert.equal(result.valid, false);
    assert.match(result.errors.join('\n'), expectedError);
  });
}

test('parses valid JSON and reports bad JSON, oversize input, and non-objects without throwing', () => {
  const json = JSON.stringify(draft);
  assert.deepEqual(parsePoDraftText(json, json.length), { valid: true, errors: [], draft });
  for (const [input, size, expected] of [
    ['{', 1, /valid JSON/i], [json, PO_DRAFT_MAX_FILE_BYTES + 1, /larger/i],
    [null, PO_DRAFT_MAX_FILE_BYTES + 1, /larger/i],
    ...['null', '[]', '123', '"text"'].map(text => [text, text.length, /JSON object/i]),
  ]) {
    const result = parsePoDraftText(input, size);
    assert.equal(result.valid, false);
    assert.equal(result.draft, null);
    assert.match(result.errors.join('\n'), expected);
  }
});

test('matches numeric and string vendor IDs and treats an unknown ID as authoritative', () => {
  const other = { id: '7', name: 'Other' };
  const vendors = [vendor, other];
  for (const [id, expected] of [['42', vendor], [7, other]]) {
    assert.deepEqual(matchVendor({ vendorId: id, vendorName: 'Wrong' }, vendors),
      { status: 'matched', vendor: expected, message: '' });
  }
  const unknown = matchVendor({ vendorId: 99, vendorName: 'Acme' }, vendors);
  assert.equal(unknown.status, 'unmatched');
  assert.equal(unknown.vendor, null);
  assert.match(unknown.message, /99/);
});

test('matches plain and nested vendor names case-insensitively and reports ambiguity', () => {
  const other = { id: 7, name: 'ACME' };
  for (const v of [other, vendor]) assert.equal(matchVendor({ vendorName: ' acMe ' }, [v]).vendor, v);
  const ambiguous = matchVendor(draft, [other, vendor]);
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(ambiguous.vendor, null);
  assert.match(ambiguous.message, /more than one/i);
  assert.equal(matchVendor(draft, undefined).status, 'unmatched');
});

test('matches SKUs against the vendor and keeps draft prices independent of catalog prices', () => {
  const items = matchItems({ items: [
    line, { sku: ' BIT-1 ', qty: 1, unitPrice: null }, { ...line, unitPrice: 2.5 },
    { sku: 'NEW', qty: 2, unitPrice: 0 },
  ] }, vendor);
  assert.deepEqual(items[0], {
    ...line, skuMatched: true, catalogPrice: 2.5, priceDiffersFromCatalog: true, missingPrice: false,
  });
  assert.deepEqual(items[1], {
    sku: 'BIT-1', description: 'Catalog drill bit', qty: 1, unitPrice: null,
    skuMatched: true, catalogPrice: 2.5, priceDiffersFromCatalog: false, missingPrice: true,
  });
  assert.equal(items[2].priceDiffersFromCatalog, false);
  assert.deepEqual(items[3], {
    sku: 'NEW', description: '', qty: 2, unitPrice: 0,
    skuMatched: false, catalogPrice: null, priceDiffersFromCatalog: false, missingPrice: false,
  });
});

test('analysis totals priced lines and distinguishes SKU and price warnings from blockers', () => {
  const review = { ...draft, items: [line, { sku: 'NEW', qty: 2, unitPrice: 4.5 }] };
  const ready = analyzePoDraft(review, { vendors: [vendor], pos: [] });
  assert.equal(ready.total, 15.75);
  assert.equal(ready.unmatchedSkus, 1);
  assert.equal(ready.canApprove, true);
  assert.deepEqual(ready.blockers, []);
  const blocked = analyzePoDraft({ ...review, items: [...review.items, { ...line, unitPrice: null }] }, {
    vendors: undefined, pos: [{ sourceRequestId: draft.requestId }],
  });
  assert.equal(blocked.canApprove, false);
  assert.equal(blocked.alreadyApproved, true);
  assert.equal(blocked.missingPrices, 1);
  assert.equal(blocked.total, 15.75);
  const messages = blocked.blockers.join('\n');
  for (const pattern of [/no vendor/i, /no price/i, /already created/i]) assert.match(messages, pattern);
});

test('both approval entry points reject an existing request, including on a repeated append', () => {
  const existing = [{ id: 3, sourceRequestId: draft.requestId }];
  const duplicate = error => error instanceof DraftApprovalError && error.code === 'duplicate';
  assert.throws(() => buildPurchaseOrderFromDraft(draft, { ...context, pos: existing }), duplicate);
  assert.throws(() => appendDraftPurchaseOrder(existing, draft, context), duplicate);
  const first = appendDraftPurchaseOrder([], draft, context);
  const snapshot = structuredClone(first.pos);
  assert.throws(() => appendDraftPurchaseOrder(first.pos, draft, context), duplicate);
  assert.deepEqual(first.pos, snapshot);
});

test('appends one manual-shaped Draft with provenance, vendor numbering, addresses and totals', () => {
  const existing = [
    { id: 100, vendorId: 42, poNumber: 'ACM-001', items: [{ qty: 3 }], documents: [{ name: 'one.pdf' }] },
    { id: 105, vendorId: '42', poNumber: 'ACM-002', notes: 'Keep this', status: 'Paid' },
  ];
  const before = structuredClone(existing);
  const review = { ...draft, orderDate: '2026-04-03', items: [line, { sku: 'A', description: 'Anchor', qty: 2, unitPrice: 1.5 }] };
  const { pos, po } = appendDraftPurchaseOrder(existing, review, context);
  assert.deepEqual(existing, before);
  assert.deepEqual(pos, [...before, po]);

  const manual = finalizeNewPurchaseOrder({
    ...createBlankPurchaseOrder(myCompany, '2026-04-03'),
    vendorId: '42', poNumber: 'ACM-003', notes: 'Restock the bins.',
    items: [
      { id: 500, sku: 'bit-1', description: 'Drill bit', qty: 3, unitPrice: 2.25 },
      { id: 501, sku: 'A', description: 'Anchor', qty: 2, unitPrice: 1.5 },
    ],
  }, 502);
  assert.deepEqual(po, { ...manual, sourceRequestId: draft.requestId, createdBy: draft.createdBy });
  assert.equal(po.status, 'Draft');
  assert.equal(po.totalAmount, 9.75);
  assert.deepEqual(po.documents, []);
  for (const prefix of ['ship', 'bill']) {
    assert.deepEqual(['Address', 'Address2', 'City', 'State', 'Zip'].map(field => po[prefix + field]),
      ['12 Main St', 'Suite 8', 'Albany', 'NY', '12207']);
  }
});

test('a vendor without a prefix uses the approval year and the overall PO count', () => {
  const po = buildPurchaseOrderFromDraft(draft, {
    ...context, vendors: [{ ...vendor, poPrefix: '' }], pos: [{ vendorId: 9 }],
  });
  assert.equal(po.poNumber, 'PO-2026-002');
  assert.equal(po.orderDate, '2026-04-02');
});
