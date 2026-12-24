// Validation, review and append-only construction for Lobo outgoing orders.
import { isIsoTimestamp, isRealDate, PAYMENT_TERMS_OPTIONS, REQUEST_ID_PATTERN } from './botPoDrafts.js';
import { createOutgoingOrderForm } from './outgoingOrders.js';

export const ORDER_DRAFT_SCHEMA_VERSION = 1;
export const ORDER_DRAFT_MAX_FILE_BYTES = 256 * 1024;
export const ORDER_DRAFT_MAX_ITEMS = 200;

const fields = new Set([
  'schemaVersion', 'requestId', 'org', 'createdBy', 'createdAt', 'customerId', 'customerName',
  'poNumber', 'customer_po_number', 'date', 'order_date', 'paymentTerms', 'items', 'lines',
  'shippingCost', 'isPartnerShipping', 'shippingCompany', 'tracking', 'notes',
]);
const itemFields = new Set(['sku', 'description', 'qty', 'price', 'unitPrice']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value, max) => typeof value === 'string' && value.trim() && value.length <= max;
const nonnegative = value => Number.isFinite(value) && value >= 0;

function checkFields(object, allowed, errors, label = '') {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) errors.push(`${label}Unknown field "${key}".`);
  }
}

function readAlias(object, key, alias, errors, label = '') {
  if (object[key] === undefined) return object[alias];
  if (object[alias] !== undefined && object[alias] !== object[key]) {
    errors.push(`${label}${key} and ${alias} must agree.`);
  }
  return object[key];
}

export function validateLoboOrderDraft(raw) {
  if (!isObject(raw)) return { valid: false, errors: ['The file must contain a JSON object.'] };
  const errors = [];
  checkFields(raw, fields, errors);
  if (raw.schemaVersion !== ORDER_DRAFT_SCHEMA_VERSION) errors.push('schemaVersion must be 1.');
  if (typeof raw.requestId !== 'string' || !REQUEST_ID_PATTERN.test(raw.requestId)) {
    errors.push('requestId must start with a letter or number and use 8–100 letters, digits, dots, dashes or underscores.');
  }
  if (raw.org !== 'lobo') errors.push('org must be "lobo".');
  if (!nonempty(raw.createdBy, 100)) errors.push('createdBy must be a non-empty bot name (100 characters max).');
  if (!isIsoTimestamp(raw.createdAt) || !isRealDate(raw.createdAt.slice(0, 10)) || Number(raw.createdAt.slice(11, 13)) > 23) {
    errors.push('createdAt must be a real ISO 8601 timestamp with a time zone.');
  }
  if (raw.customerId === undefined && raw.customerName === undefined) errors.push('Provide customerId and/or customerName.');
  if (raw.customerId !== undefined && !Number.isSafeInteger(raw.customerId) && !nonempty(raw.customerId, 100)) {
    errors.push('customerId must be an integer or non-empty text (100 characters max).');
  }
  if (raw.customerName !== undefined && !nonempty(raw.customerName, 200)) {
    errors.push('customerName must be non-empty text (200 characters max).');
  }
  const poNumber = readAlias(raw, 'poNumber', 'customer_po_number', errors);
  if (!nonempty(poNumber, 100)) errors.push('poNumber must be non-empty text (100 characters max).');
  const date = readAlias(raw, 'date', 'order_date', errors);
  if (date !== undefined && !isRealDate(date)) errors.push('date must be a real date as YYYY-MM-DD.');
  if (raw.paymentTerms !== undefined && !PAYMENT_TERMS_OPTIONS.includes(raw.paymentTerms)) {
    errors.push(`paymentTerms must be one of ${PAYMENT_TERMS_OPTIONS.join(', ')}.`);
  }
  if (raw.shippingCost !== undefined && !nonnegative(raw.shippingCost)) errors.push('shippingCost must be a number of 0 or more.');
  if (raw.isPartnerShipping !== undefined && typeof raw.isPartnerShipping !== 'boolean') errors.push('isPartnerShipping must be true or false.');
  for (const [key, limit] of [['shippingCompany', 100], ['tracking', 200], ['notes', 2000]]) {
    if (raw[key] !== undefined && (typeof raw[key] !== 'string' || raw[key].length > limit)) {
      errors.push(`${key} must be text of ${limit} characters or fewer.`);
    }
  }

  const items = raw.items ?? raw.lines;
  if (raw.items !== undefined && raw.lines !== undefined) errors.push('Send either items or lines, never both.');
  if (!Array.isArray(items) || !items.length || items.length > ORDER_DRAFT_MAX_ITEMS) {
    errors.push(`items must be a list of 1–${ORDER_DRAFT_MAX_ITEMS} lines.`);
  } else {
    for (const [index, item] of items.entries()) {
      const label = `Item ${index + 1}: `;
      if (!isObject(item)) { errors.push(label + 'Expected an object.'); continue; }
      checkFields(item, itemFields, errors, label);
      if (!nonempty(item.sku, 64)) errors.push(label + 'sku must be non-empty text (64 characters max).');
      if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > 500)) {
        errors.push(label + 'description must be text of 500 characters or fewer.');
      }
      if (!Number.isFinite(item.qty) || item.qty <= 0) errors.push(label + 'qty must be a number greater than 0.');
      const price = readAlias(item, 'price', 'unitPrice', errors, label);
      if (price !== undefined && price !== null && !nonnegative(price)) errors.push(label + 'price must be a number of 0 or more.');
    }
  }
  return { valid: !errors.length, errors };
}

export function parseLoboOrderDraftText(text, size) {
  try {
    if (size > ORDER_DRAFT_MAX_FILE_BYTES || (typeof text === 'string' && new Blob([text]).size > ORDER_DRAFT_MAX_FILE_BYTES)) {
      return { valid: false, errors: ['The file is larger than 256 KiB.'], draft: null };
    }
    const draft = JSON.parse(text);
    const result = validateLoboOrderDraft(draft);
    return { ...result, draft: result.valid ? draft : null };
  } catch {
    return { valid: false, errors: ['The file is not valid JSON.'], draft: null };
  }
}

const normalize = value => typeof value === 'string' ? value.trim().toLocaleLowerCase() : '';

export function matchCustomer(draft, customers) {
  const eligible = Array.isArray(customers) ? customers.filter(c => c && !c.isPartner) : [];
  const byId = draft.customerId !== undefined;
  const name = normalize(draft.customerName);
  const matches = eligible.filter(c => byId
    ? c.id != null && String(c.id) === String(draft.customerId)
    : name && normalize(c.company) === name);
  const label = byId ? `ID "${draft.customerId}"` : `name "${draft.customerName}"`;
  if (!matches.length) return { status: 'unmatched', customer: null, message: `No non-partner customer matches ${label}.` };
  if (matches.length > 1) {
    return { status: 'ambiguous', customer: null, message: `More than one customer matches ${label}. Provide a unique customerId.` };
  }
  const [customer] = matches;
  if (!Number.isSafeInteger(Number(customer.id)) || Number(customer.id) <= 0) {
    return { status: 'unmatched', customer: null, message: 'The matching customer needs a valid numeric ID.' };
  }
  return { status: 'matched', customer, message: '' };
}

// The pricing editor stores number input values as strings. A blank is never a zero price.
function customerPrice(customer, sku) {
  if (!Array.isArray(customer?.pricingRecords)) return null;
  const value = customer.pricingRecords.find(record => record?.sku === sku)?.price;
  const price = typeof value === 'string' && value.trim() ? Number(value) : value;
  return nonnegative(price) ? price : null;
}

export function analyzeLoboOrderDraft(draft, { customers, settings, cogs = {}, outgoingOrders = [], now = new Date() }) {
  const customerMatch = matchCustomer(draft, customers);
  const { customer } = customerMatch;
  const paymentTerms = draft.paymentTerms ?? (customer?.paymentTerms || 'Due on Receipt');
  const skus = new Set((settings || []).map(setting => setting?.sku));
  const items = (draft.items ?? draft.lines).map(line => {
    const sku = line.sku.trim();
    const suppliedPrice = line.price ?? line.unitPrice;
    const price = suppliedPrice ?? customerPrice(customer, sku);
    return {
      sku, skuMatched: skus.has(sku), description: line.description || '', qty: line.qty,
      price, fromCustomer: suppliedPrice == null && price !== null,
      unitCost: Object.hasOwn(cogs, sku) ? cogs[sku] || 0 : 0,
      subtotal: price === null ? null : price * line.qty,
    };
  });
  const total = items.reduce((sum, item) => sum + (item.subtotal ?? 0), 0);
  const approvedOrder = outgoingOrders.find(order => order?.sourceRequestId === draft.requestId);
  const blockers = [];
  if (!customer) blockers.push(customerMatch.message);
  if (!PAYMENT_TERMS_OPTIONS.includes(paymentTerms)) blockers.push('Specify payment terms supported by the outgoing order form.');
  if (items.some(item => !item.skuMatched)) blockers.push('Every SKU must match Lobo inventory.');
  if (items.some(item => item.price === null)) blockers.push('Every line needs a price.');
  if (!Number.isFinite(total)) blockers.push('The order total is too large.');
  if (approvedOrder) blockers.push('An outgoing order was already created from this request.');
  return {
    customerMatch, paymentTerms, items, total, approvedOrder, blockers, canApprove: !blockers.length,
    poNumber: draft.poNumber ?? draft.customer_po_number,
    date: draft.date ?? draft.order_date ?? now.toISOString().slice(0, 10),
  };
}

export function buildOutgoingOrderFromDraft(draft, context) {
  const { errors } = validateLoboOrderDraft(draft);
  if (errors.length) throw new Error(errors.join(' '));
  const review = analyzeLoboOrderDraft(draft, context);
  if (!review.canApprove) throw new Error(review.blockers.join(' '));

  const used = new Set((context.outgoingOrders || []).map(order => String(order.id)));
  let id = context.idBase ?? Date.now();
  while (Number.isSafeInteger(id) && used.has(String(id))) id++;
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Could not allocate a new outgoing order ID.');
  return createOutgoingOrderForm({
    id, date: review.date, poNumber: review.poNumber,
    customerId: Number(review.customerMatch.customer.id), paymentTerms: review.paymentTerms,
    items: review.items.map(({ sku, qty, price, unitCost }) => ({
      sku, count: qty, backorderedQty: 0, price, unitCost,
    })),
    shippingCost: draft.shippingCost, isPartnerShipping: draft.isPartnerShipping,
    shippingCompany: draft.shippingCompany, tracking: draft.tracking,
    sourceRequestId: draft.requestId, createdBy: draft.createdBy,
  });
}

// Called inside the outgoing order read/write transaction. Never upsert a draft.
export function appendDraftOutgoingOrder(current, draft, context) {
  const order = buildOutgoingOrderFromDraft(draft, { ...context, outgoingOrders: current });
  return { outgoingOrders: [...current, order], order };
}
