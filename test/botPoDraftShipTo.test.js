import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzePoDraft,
  appendDraftPurchaseOrder,
  buildPurchaseOrderFromDraft,
  parsePaymentTerms,
  parsePoDraftText,
  validatePoDraft,
} from '../src/utils/botPoDrafts.js';
import { createBlankPurchaseOrder } from '../src/utils/purchaseOrders.js';
import { renderPurchaseOrder } from '../src/utils/printablePurchaseOrder.js';

const baseDraft = {
  schemaVersion: 1, requestId: 'dropship-0001', org: 'timothy',
  createdBy: 'Stock bot', createdAt: '2026-04-01T13:30:00-04:00',
  vendorName: 'Acme', items: [{ sku: 'bit-1', qty: 2, unitPrice: 3 }],
};
const shipTo = {
  name: 'Example Customer LLC',
  lines: ['100 Sample Rd', 'Suite 4'],
  city: 'Springfield', state: 'IL', zip: '62701', country: 'USA', phone: '555-0100',
};
const dropShipDraft = { ...baseDraft, dropShip: true, shipTo, paymentTerms: 'Net 30' };
const vendor = { id: 42, name: 'Acme', poPrefix: 'ACM-', products: [{ sku: 'BIT-1', price: '3' }] };
const myCompany = { name: 'Home Co', address1: '12 Main St', address2: 'Suite 8', city: 'Albany', state: 'NY', zip: '12207' };
const context = { vendors: [vendor], myCompany, now: new Date('2026-04-02T12:00:00Z'), idBase: 500 };
const errorsOf = (changes) => validatePoDraft({ ...dropShipDraft, ...changes }).errors.join(' | ');

test('a full drop-ship draft validates, and every new field is optional', () => {
  assert.deepEqual(validatePoDraft(dropShipDraft), { valid: true, errors: [] });
  assert.deepEqual(validatePoDraft({ ...baseDraft, paymentTerms: 'Due on Receipt' }), { valid: true, errors: [] });
  assert.deepEqual(validatePoDraft({ ...baseDraft, dropShip: false }), { valid: true, errors: [] });
  // A ship-to for a normal (non drop ship) order needs no name.
  const unnamed = { ...shipTo, name: undefined };
  assert.deepEqual(validatePoDraft({ ...baseDraft, shipTo: { lines: ['1 Dock St'], city: 'Athens' } }), { valid: true, errors: [] });
  assert.deepEqual(validatePoDraft({ ...baseDraft, shipTo: unnamed }), { valid: true, errors: [] });
  assert.deepEqual(parsePoDraftText(JSON.stringify(dropShipDraft)).draft, dropShipDraft);
});

const badCases = [
  ['dropShip without shipTo', { shipTo: undefined }, /shipTo is required when dropShip is true/],
  ['dropShip not boolean', { dropShip: 'yes' }, /dropShip must be true or false/],
  ['dropShip without a recipient name', { shipTo: { ...shipTo, name: ' ' } }, /shipTo\.name is required/],
  ['name on a non drop ship order', { dropShip: false, shipTo }, /only used for drop ship/],
  ['shipTo not an object', { shipTo: 'home' }, /shipTo must be an object/],
  ['shipTo array', { shipTo: [] }, /shipTo must be an object/],
  ['unknown key inside shipTo', { shipTo: { ...shipTo, county: 'x' } }, /shipTo: unknown field "county"/],
  ['missing lines', { shipTo: { ...shipTo, lines: undefined } }, /shipTo\.lines must be a list/],
  ['empty lines', { shipTo: { ...shipTo, lines: [] } }, /shipTo\.lines must be a list/],
  ['lines not an array', { shipTo: { ...shipTo, lines: '1 Main' } }, /shipTo\.lines must be a list/],
  ['three lines', { shipTo: { ...shipTo, lines: ['a', 'b', 'c'] } }, /at most 2/],
  ['blank line', { shipTo: { ...shipTo, lines: ['1 Main', '  '] } }, /shipTo\.lines\[1\]/],
  ['non-string line', { shipTo: { ...shipTo, lines: [5] } }, /shipTo\.lines\[0\]/],
  ['long line', { shipTo: { ...shipTo, lines: ['a'.repeat(201)] } }, /shipTo\.lines\[0\]/],
  ['missing city', { shipTo: { ...shipTo, city: undefined } }, /shipTo\.city is required/],
  ['blank city', { shipTo: { ...shipTo, city: ' ' } }, /shipTo\.city is required/],
  ['long name', { shipTo: { ...shipTo, name: 'n'.repeat(201) } }, /shipTo\.name must be text/],
  ['numeric zip', { shipTo: { ...shipTo, zip: 62701 } }, /shipTo\.zip must be text/],
  ['long state', { shipTo: { ...shipTo, state: 's'.repeat(51) } }, /shipTo\.state/],
  ['long country', { shipTo: { ...shipTo, country: 'c'.repeat(101) } }, /shipTo\.country/],
  ['long phone', { shipTo: { ...shipTo, phone: '5'.repeat(51) } }, /shipTo\.phone/],
  ['null phone', { shipTo: { ...shipTo, phone: null } }, /shipTo\.phone/],
  ['unsupported terms', { paymentTerms: 'Net 30 days' }, /paymentTerms must be one of/],
  ['lowercase terms', { paymentTerms: 'net 30' }, /paymentTerms must be one of/],
  ['Custom without days', { paymentTerms: 'Custom' }, /paymentTerms must be one of/],
  ['Net 0', { paymentTerms: 'Net 0' }, /paymentTerms must be one of/],
  ['Net 366', { paymentTerms: 'Net 366' }, /paymentTerms must be one of/],
  ['numeric terms', { paymentTerms: 30 }, /paymentTerms must be one of/],
  ['null terms', { paymentTerms: null }, /paymentTerms must be one of/],
];
for (const [label, changes, pattern] of badCases) {
  test(`rejects ${label}`, () => {
    const result = validatePoDraft({ ...dropShipDraft, ...changes });
    assert.equal(result.valid, false);
    assert.match(result.errors.join(' | '), pattern);
  });
}

test('keeps rejecting unknown top-level fields next to the new ones', () => {
  assert.match(errorsOf({ shipCountry: 'USA' }), /Unknown field "shipCountry"/);
});

test('maps payment terms onto the PO termType and termDays', () => {
  for (const terms of ['Due on Receipt', 'Net 15', 'Net 30', 'Net 45', 'Net 60']) {
    assert.deepEqual(parsePaymentTerms(terms), { termType: terms, termDays: 0 });
  }
  assert.deepEqual(parsePaymentTerms('Net 20'), { termType: 'Custom', termDays: 20 });
  assert.deepEqual(parsePaymentTerms('Net 365'), { termType: 'Custom', termDays: 365 });
  assert.equal(parsePaymentTerms('Custom'), null);
});

test('approving a drop-ship draft sets the ship-to, drop ship flag and terms, and leaves Bill To alone', () => {
  const po = buildPurchaseOrderFromDraft(dropShipDraft, { ...context, pos: [] });
  assert.equal(po.isDropShip, true);
  assert.equal(po.dropShipRecipient, 'Example Customer LLC');
  assert.deepEqual(['shipAddress', 'shipAddress2', 'shipCity', 'shipState', 'shipZip', 'shipCountry', 'shipPhone'].map(k => po[k]),
    ['100 Sample Rd', 'Suite 4', 'Springfield', 'IL', '62701', 'USA', '555-0100']);
  assert.equal(po.termType, 'Net 30');
  assert.equal(po.termDays, 0);
  assert.deepEqual(['billAddress', 'billAddress2', 'billCity', 'billState', 'billZip'].map(k => po[k]),
    ['12 Main St', 'Suite 8', 'Albany', 'NY', '12207']);
  assert.equal(po.status, 'Draft');
  assert.equal(po.totalAmount, 6);
  assert.equal(po.sourceRequestId, 'dropship-0001');
  assert.equal(appendDraftPurchaseOrder([], dropShipDraft, context).po.shipCity, 'Springfield');
});

test('a ship-to replaces every default ship-to field, even the ones it leaves out', () => {
  const po = buildPurchaseOrderFromDraft({ ...baseDraft, shipTo: { lines: ['1 Dock St'], city: 'Athens' } }, { ...context, pos: [] });
  assert.equal(po.isDropShip, false);
  assert.equal(po.dropShipRecipient, '');
  assert.deepEqual(['shipAddress', 'shipAddress2', 'shipCity', 'shipState', 'shipZip'].map(k => po[k]),
    ['1 Dock St', '', 'Athens', '', '']);
  assert.equal('shipCountry' in po, false);
  assert.equal('shipPhone' in po, false);
  assert.equal(po.billAddress, '12 Main St');
});

test('trims text, maps a custom Net N to Custom, and ignores dropShip: false', () => {
  const po = buildPurchaseOrderFromDraft({
    ...baseDraft, dropShip: false, paymentTerms: 'Net 20',
    shipTo: { lines: ['  1 Dock St '], city: ' Athens ', state: ' GA ' },
  }, { ...context, pos: [] });
  assert.equal(po.termType, 'Custom');
  assert.equal(po.termDays, 20);
  assert.equal(po.shipAddress, '1 Dock St');
  assert.equal(po.shipCity, 'Athens');
  assert.equal(po.shipState, 'GA');
});

test('omitted fields keep today\'s defaults: company ship-to, Due on Receipt, not a drop ship', () => {
  const po = buildPurchaseOrderFromDraft(baseDraft, { ...context, pos: [] });
  const blank = createBlankPurchaseOrder(myCompany, '2026-04-02');
  for (const key of ['isDropShip', 'dropShipRecipient', 'termType', 'termDays',
    'shipAddress', 'shipAddress2', 'shipCity', 'shipState', 'shipZip']) {
    assert.equal(po[key], blank[key], key);
  }
  assert.equal(po.isDropShip, false);
  assert.equal(po.termType, 'Due on Receipt');
  assert.equal(po.shipAddress, '12 Main St');
  assert.equal('shipCountry' in po, false);
  assert.equal('shipPhone' in po, false);
  // terms alone leave the ship-to untouched
  const termsOnly = buildPurchaseOrderFromDraft({ ...baseDraft, paymentTerms: 'Net 15' }, { ...context, pos: [] });
  assert.equal(termsOnly.termType, 'Net 15');
  assert.equal(termsOnly.shipAddress, '12 Main St');
  assert.equal(termsOnly.isDropShip, false);
});

test('analysis reports ship-to and terms for the card, and nothing for old drafts', () => {
  const analysis = analyzePoDraft(dropShipDraft, { vendors: [vendor], pos: [] });
  assert.deepEqual(analysis.shipTo, { dropShip: true, ...shipTo });
  assert.equal(analysis.paymentTerms, 'Net 30');
  assert.equal(analysis.canApprove, true);
  const plain = analyzePoDraft(baseDraft, { vendors: [vendor], pos: [] });
  assert.equal(plain.shipTo, null);
  assert.equal(plain.paymentTerms, null);
});

test('the printable PO shows the drop-ship address, country and phone, and is unchanged without them', async () => {
  const po = buildPurchaseOrderFromDraft(dropShipDraft, { ...context, pos: [] });
  const html = await renderPurchaseOrder(po, vendor, myCompany, null);
  assert.match(html, /Example Customer LLC/);
  assert.match(html, /100 Sample Rd<br>/);
  assert.match(html, /Springfield, IL 62701<br>USA<br>555-0100/);
  assert.match(html, /TERMS:<\/span> <span>Net 30/);
  const plain = buildPurchaseOrderFromDraft(baseDraft, { ...context, pos: [] });
  const plainHtml = await renderPurchaseOrder(plain, vendor, myCompany, null);
  assert.doesNotMatch(plainHtml, /USA|555-0100/);
  assert.match(plainHtml, /Albany, NY 12207\s*<\/div>/);
  const escaped = await renderPurchaseOrder({ ...po, shipCountry: '<b>x</b>' }, vendor, myCompany, null);
  assert.match(escaped, /&lt;b&gt;x&lt;\/b&gt;/);
});
