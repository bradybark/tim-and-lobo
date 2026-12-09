// Bot-written draft purchase orders for Timothy's Toolbox.
//
// Bots drop JSON files into document-storage/timothys-toolbox/po-drafts/.
// Nothing here writes to the app's data: this module only validates drafts,
// matches them against the vendor list, and builds the PO that the owner
// creates by pressing Approve. See docs/bot-po-drafts.md for the file format.
import {
  createBlankPurchaseOrder,
  finalizeNewPurchaseOrder,
  deletedOrderRecord,
  getNextPurchaseOrderNumber,
} from './purchaseOrders.js';

export const PO_DRAFT_SCHEMA_VERSION = 1;
export const PO_DRAFT_MAX_FILE_BYTES = 256 * 1024;
export const PO_DRAFT_MAX_ITEMS = 200;

const TOP_LEVEL_FIELDS = new Set([
  'schemaVersion', 'requestId', 'org', 'createdBy', 'createdAt',
  'vendorId', 'vendorName', 'orderDate', 'items', 'notes',
]);
const ITEM_FIELDS = new Set(['sku', 'description', 'qty', 'unitPrice']);
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{7,99}$/;
const MAX_QTY = 1_000_000;
const MAX_PRICE = 1_000_000;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const normalize = (value) => String(value ?? '').trim().toLocaleLowerCase();
const vendorDisplayName = (vendor) => vendor?.name?.name || vendor?.name || '';

function isRealDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isIsoTimestamp(value) {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value)
    && !Number.isNaN(new Date(value).getTime());
}

// Strictly validates a parsed draft. Never throws; returns every problem found.
export function validatePoDraft(raw) {
  const errors = [];
  if (!isPlainObject(raw)) return { valid: false, errors: ['The file must contain a JSON object.'] };

  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_FIELDS.has(key)) errors.push(`Unknown field "${key}".`);
  }
  if (raw.schemaVersion !== PO_DRAFT_SCHEMA_VERSION) errors.push(`schemaVersion must be ${PO_DRAFT_SCHEMA_VERSION}.`);
  if (typeof raw.requestId !== 'string' || !REQUEST_ID_PATTERN.test(raw.requestId)) {
    errors.push('requestId must be 8-100 characters: letters, numbers, dot, dash or underscore.');
  }
  if (raw.org !== 'timothy') errors.push('org must be "timothy".');
  if (typeof raw.createdBy !== 'string' || !raw.createdBy.trim() || raw.createdBy.length > 100) {
    errors.push('createdBy must be a non-empty bot name (100 characters max).');
  }
  if (!isIsoTimestamp(raw.createdAt)) errors.push('createdAt must be an ISO 8601 timestamp with a time zone.');

  const hasVendorId = raw.vendorId !== undefined && raw.vendorId !== null && raw.vendorId !== '';
  const hasVendorName = raw.vendorName !== undefined && raw.vendorName !== null && raw.vendorName !== '';
  if (hasVendorId && !(typeof raw.vendorId === 'string' || isFiniteNumber(raw.vendorId))) errors.push('vendorId must be a string or number.');
  if (hasVendorName && (typeof raw.vendorName !== 'string' || !raw.vendorName.trim() || raw.vendorName.length > 200)) {
    errors.push('vendorName must be a non-empty string (200 characters max).');
  }
  if (!hasVendorId && !hasVendorName) errors.push('Provide vendorId and/or vendorName.');

  if (raw.orderDate !== undefined && !isRealDate(raw.orderDate)) errors.push('orderDate must be a real date as YYYY-MM-DD.');
  if (raw.notes !== undefined && (typeof raw.notes !== 'string' || raw.notes.length > 2000)) {
    errors.push('notes must be text of 2000 characters or fewer.');
  }

  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    errors.push('items must be a non-empty list.');
  } else if (raw.items.length > PO_DRAFT_MAX_ITEMS) {
    errors.push(`items may hold at most ${PO_DRAFT_MAX_ITEMS} lines.`);
  } else {
    raw.items.forEach((item, index) => {
      const label = `Item ${index + 1}`;
      if (!isPlainObject(item)) { errors.push(`${label} must be an object.`); return; }
      for (const key of Object.keys(item)) {
        if (!ITEM_FIELDS.has(key)) errors.push(`${label}: unknown field "${key}".`);
      }
      if (typeof item.sku !== 'string' || !item.sku.trim() || item.sku.length > 64) errors.push(`${label}: sku must be a non-empty string (64 characters max).`);
      if (item.description !== undefined && (typeof item.description !== 'string' || item.description.length > 500)) errors.push(`${label}: description must be text of 500 characters or fewer.`);
      if (!isFiniteNumber(item.qty) || item.qty <= 0 || item.qty > MAX_QTY) errors.push(`${label}: qty must be a number greater than 0.`);
      if (item.unitPrice !== null && item.unitPrice !== undefined
        && (!isFiniteNumber(item.unitPrice) || item.unitPrice < 0 || item.unitPrice > MAX_PRICE)) {
        errors.push(`${label}: unitPrice must be a number 0 or greater, or null.`);
      }
    });
  }

  return { valid: errors.length === 0, errors };
}

// Parses the text of a draft file. Never throws.
export function parsePoDraftText(text, size = String(text ?? '').length) {
  if (size > PO_DRAFT_MAX_FILE_BYTES) {
    return { valid: false, errors: [`The file is larger than ${PO_DRAFT_MAX_FILE_BYTES / 1024} KB.`], draft: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { valid: false, errors: ['The file is not valid JSON.'], draft: null };
  }
  const result = validatePoDraft(parsed);
  return { ...result, draft: result.valid ? parsed : null };
}

// Finds the vendor a draft refers to. vendorId wins; a vendorId that is not in
// the list is reported as unmatched instead of silently falling back to a name.
export function matchVendor(draft, vendors) {
  const list = Array.isArray(vendors) ? vendors : [];
  if (draft.vendorId !== undefined && draft.vendorId !== null && draft.vendorId !== '') {
    const byId = list.find(v => String(v.id) === String(draft.vendorId));
    return byId
      ? { status: 'matched', vendor: byId, message: '' }
      : { status: 'unmatched', vendor: null, message: `No vendor has the id "${draft.vendorId}".` };
  }
  const wanted = normalize(draft.vendorName);
  const byName = list.filter(v => normalize(vendorDisplayName(v)) === wanted);
  if (byName.length === 1) return { status: 'matched', vendor: byName[0], message: '' };
  if (byName.length > 1) return { status: 'ambiguous', vendor: null, message: `More than one vendor is named "${draft.vendorName}".` };
  return { status: 'unmatched', vendor: null, message: `No vendor is named "${draft.vendorName}".` };
}

// Compares each draft line with the matched vendor's product list.
export function matchItems(draft, vendor) {
  const products = Array.isArray(vendor?.products) ? vendor.products : [];
  return draft.items.map((item) => {
    const product = products.find(p => normalize(p.sku) === normalize(item.sku)) || null;
    const hasPrice = isFiniteNumber(item.unitPrice);
    const catalogPrice = product && isFiniteNumber(Number(product.price)) && product.price !== '' ? Number(product.price) : null;
    return {
      sku: item.sku.trim(),
      description: (item.description || '').trim() || product?.description || '',
      qty: item.qty,
      unitPrice: hasPrice ? item.unitPrice : null,
      skuMatched: Boolean(product),
      catalogPrice,
      priceDiffersFromCatalog: hasPrice && catalogPrice !== null && Math.abs(catalogPrice - item.unitPrice) > 0.005,
      missingPrice: !hasPrice,
    };
  });
}

// Everything the Bot drafts tab shows for one valid draft.
export function analyzePoDraft(draft, { vendors, pos }) {
  const vendorMatch = matchVendor(draft, vendors);
  const items = matchItems(draft, vendorMatch.vendor);
  const missingPrices = items.filter(i => i.missingPrice).length;
  const total = items.reduce((sum, i) => sum + (i.missingPrice ? 0 : i.qty * i.unitPrice), 0);
  const alreadyApproved = Array.isArray(pos) && pos.some(p => p.sourceRequestId === draft.requestId);
  const blockers = [];
  if (vendorMatch.status !== 'matched') blockers.push(vendorMatch.message || 'The vendor is not matched.');
  if (missingPrices) blockers.push(`${missingPrices} line${missingPrices === 1 ? ' has' : 's have'} no price.`);
  if (alreadyApproved) blockers.push('A purchase order was already created from this request.');
  return {
    vendorMatch,
    items,
    missingPrices,
    total,
    unmatchedSkus: items.filter(i => !i.skuMatched).length,
    alreadyApproved,
    blockers,
    canApprove: blockers.length === 0,
  };
}

export class DraftApprovalError extends Error {
  constructor(code, message, existingPO = null) {
    super(message);
    this.name = 'DraftApprovalError';
    this.code = code;
    this.existingPO = existingPO;
  }
}

// Builds the PO that approving a draft appends. The result has the same shape
// as a PO saved from the manual form, plus the optional sourceRequestId and
// createdBy fields. Status stays "Draft" so the owner still reviews and sends it.
export function buildPurchaseOrderFromDraft(draft, { vendors, pos, deletedPos = [], myCompany, now = new Date(), idBase = Date.now() }) {
  const vendorMatch = matchVendor(draft, vendors);
  if (vendorMatch.status !== 'matched') throw new DraftApprovalError('vendor', vendorMatch.message || 'The vendor is not matched.');
  const items = matchItems(draft, vendorMatch.vendor);
  if (items.some(i => i.missingPrice)) throw new DraftApprovalError('price', 'Every line needs a price before it can be approved.');
  // A PO deleted after approval still counts: the request was already approved.
  const everCreated = [...(pos || []), ...(deletedPos || []).map(deletedOrderRecord)];
  const alreadyCreated = everCreated.find(p => p?.sourceRequestId === draft.requestId);
  if (alreadyCreated) {
    throw new DraftApprovalError('duplicate', 'A purchase order was already created from this request.', alreadyCreated);
  }

  const vendorId = String(vendorMatch.vendor.id); // the manual form stores the vendor select's string value
  const blank = createBlankPurchaseOrder(myCompany, draft.orderDate || now.toISOString().split('T')[0]);
  const newPO = {
    ...blank,
    vendorId,
    poNumber: getNextPurchaseOrderNumber({ vendors, pos, deletedPos, vendorId, year: now.getFullYear() }),
    notes: draft.notes || '',
    items: items.map((item, index) => ({
      id: idBase + index,
      sku: item.sku,
      description: item.description,
      qty: item.qty,
      unitPrice: item.unitPrice,
    })),
    sourceRequestId: draft.requestId,
    createdBy: draft.createdBy,
  };
  return finalizeNewPurchaseOrder(newPO, idBase + items.length);
}

// Pure "append one PO" step for the committed PO list. Existing orders are
// returned untouched, and the same request can never be appended twice.
export function appendDraftPurchaseOrder(currentPos, draft, context) {
  const current = Array.isArray(currentPos) ? currentPos : [];
  const po = buildPurchaseOrderFromDraft(draft, { ...context, pos: current });
  return { pos: [...current, po], po };
}
