// The review and commit rules share the same validation. No filesystem or React state here.
import { isIsoTimestamp, isRealDate, REQUEST_ID_PATTERN } from './botPoDrafts.js';
import { deletedOrderRecord, invoiceDueDate, numberKey } from './purchaseOrders.js';

export const MAX_INVOICE_JSON_BYTES = 64 * 1024;
export const MAX_INVOICE_PDF_BYTES = 25 * 1024 * 1024;
const optionalFields = ['invoiceNumber', 'shipDate', 'carrier', 'tracking'];
const fields = new Set(['schemaVersion', 'requestId', 'org', 'createdBy', 'createdAt',
  'poNumber', 'invoiceDate', 'pdfFile', ...optionalFields]);

export const isTemporaryName = name => /(?:^|\.)tmp(?:[.-]|$)/i.test(name);
export const isLocalFileName = name => typeof name === 'string' && name.length > 0 && name.length <= 255
  && name.trim() === name && !/[<>:"/\\|?*]/.test(name) && !Array.from(name).some(c => c.charCodeAt(0) < 32)
  && name !== '.' && name !== '..';

export function validatePoInvoice(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['The file must contain a JSON object.'] };
  }
  for (const key of Object.keys(raw)) {
    if (!fields.has(key)) errors.push(`Unknown field "${key}".`);
  }
  if (raw.schemaVersion !== 1) errors.push('schemaVersion must be 1.');
  if (typeof raw.requestId !== 'string' || !REQUEST_ID_PATTERN.test(raw.requestId)) {
    errors.push('requestId must be 8–100 characters, beginning with a letter or number and using letters, numbers, dot, dash or underscore.');
  }
  if (raw.org !== 'timothy') errors.push('org must be "timothy".');
  if (!isIsoTimestamp(raw.createdAt) || raw.createdAt.length > 64 || !isRealDate(raw.createdAt.slice(0, 10))
    || Number(raw.createdAt.slice(11, 13)) > 23) {
    errors.push('createdAt must be a real ISO 8601 timestamp with a time zone.');
  }
  for (const [key, limit] of [['createdBy', 100], ['poNumber', 100], ['invoiceNumber', 100], ['carrier', 100], ['tracking', 200]]) {
    if (!Object.hasOwn(raw, key) && optionalFields.includes(key)) continue;
    if (typeof raw[key] !== 'string' || !raw[key].trim() || raw[key].length > limit) {
      errors.push(`${key} must be non-empty text of ${limit} characters or fewer.`);
    }
  }
  for (const key of ['invoiceDate', 'shipDate']) {
    if (key === 'shipDate' && !Object.hasOwn(raw, key)) continue;
    if (!isRealDate(raw[key])) errors.push(`${key} must be a real date as YYYY-MM-DD.`);
  }
  if (!isLocalFileName(raw.pdfFile) || !/\.pdf$/i.test(raw.pdfFile) || isTemporaryName(raw.pdfFile)) {
    errors.push('pdfFile must be a final .pdf filename in this folder (255 characters max, no paths).');
  }
  return { valid: !errors.length, errors };
}

export function parsePoInvoiceText(text, size = new Blob([text]).size) {
  if (size > MAX_INVOICE_JSON_BYTES) return { invoice: null, errors: ['The JSON file exceeds 64 KiB.'] };
  try {
    const invoice = JSON.parse(text);
    return { invoice, errors: validatePoInvoice(invoice).errors };
  } catch {
    return { invoice: null, errors: ['The file is not valid JSON.'] };
  }
}

export function analyzePoInvoice(invoice, pos, deletedPos = []) {
  const blockers = [], warnings = [];
  const deleted = deletedPos.map(deletedOrderRecord);
  const matches = order => numberKey(order?.poNumber) === numberKey(invoice.poNumber);
  const active = pos.filter(matches);
  const removed = deleted.find(matches);
  const po = active[0] || removed;
  if (removed) blockers.push('This PO is in Recently deleted.');
  else if (!po) blockers.push('Unknown PO number.');
  else if (active.length !== 1) blockers.push('Multiple purchase orders match this PO number.');
  if (po?.status === 'Paid') blockers.push('This PO is already Paid.');
  if (po?.invoiceDate) warnings.push(`This PO already has an invoice date (${po.invoiceDate}). Attaching replaces it.`);
  if (po?.documents?.length) warnings.push('This PO already has documents. Attaching adds another invoice.');
  const documentId = 'bot-invoice-' + invoice.requestId;
  const attachedPO = [...pos, ...deleted].find(order => order?.documents?.some(doc => doc.id === documentId));
  if (attachedPO) blockers.push(`This request was already attached to ${attachedPO.poNumber}.`);
  return { po, documentId, attachedPO, blockers, warnings };
}

// Called synchronously inside the existing PO read/write transaction.
export function attachPoInvoice(pos, deletedPos, invoice, document, reviewedPO) {
  const { errors } = validatePoInvoice(invoice);
  if (errors.length) throw new Error(errors.join(' '));
  const { po, blockers, documentId } = analyzePoInvoice(invoice, pos, deletedPos);
  if (blockers.length) throw new Error(blockers.join(' '));
  if (po.id !== reviewedPO.id || po.vendorId !== reviewedPO.vendorId) {
    throw new Error('The matching PO or vendor changed. Refresh before attaching.');
  }
  const updated = {
    ...po, invoiceDate: invoice.invoiceDate,
    dueDate: invoiceDueDate(invoice.invoiceDate, po.termType, po.termDays),
    documents: [...(po.documents || []), { ...document, id: documentId, type: 'invoice' }],
  };
  for (const key of optionalFields) {
    if (Object.hasOwn(invoice, key)) updated[key] = invoice[key].trim();
  }
  return pos.map(order => order === po ? updated : order);
}
