// File System Access boundary for the two-file bot invoice inbox.
import {
  checksumSha256, ensurePermission, getOrganizationStorageFolder, readOptionalFile,
  storeVendorInvoiceFile, walkDirectories, writeFile,
} from './documentStorage.js';
import {
  analyzePoInvoice, attachPoInvoice, isLocalFileName, isTemporaryName, MAX_INVOICE_JSON_BYTES,
  MAX_INVOICE_PDF_BYTES, parsePoInvoiceText,
} from './botPoInvoices.js';
import { blobToDataUrl } from './imageDataUrl.js';

export const PO_INVOICES_FOLDER = 'po-invoices';
const changed = () => new Error('The invoice files changed after review. Refresh before deciding.');

async function optionalDirectory(parent, name) {
  try { return await parent.getDirectoryHandle(name); }
  catch (error) { if (error.name === 'NotFoundError') return null; throw error; }
}

async function openInbox({ rootHandle, orgKey }, mode) {
  if (orgKey !== 'timothy') throw new Error('Bot invoice intake is available only for Timothy’s Toolbox.');
  await ensurePermission(rootHandle, mode, false);
  try { return await walkDirectories(rootHandle, [getOrganizationStorageFolder(orgKey), PO_INVOICES_FOLDER]); }
  catch (error) { if (error.name === 'NotFoundError') return null; throw error; }
}

// Compare in bounded chunks so even an oversized submission can be rejected
// and copied intact without materializing the entire file in memory.
async function sameBytes(a, b) {
  if (!a || !b) return a === b;
  if (a.size !== b.size) return false;
  const chunk = 256 * 1024;
  for (let offset = 0; offset < a.size; offset += chunk) {
    const left = new Uint8Array(await a.slice(offset, offset + chunk).arrayBuffer());
    const right = new Uint8Array(await b.slice(offset, offset + chunk).arrayBuffer());
    if (!left.every((byte, i) => byte === right[i])) return false;
  }
  return true;
}

async function archiveIndex(inbox) {
  const approved = new Set();
  const completedApprovals = new Set();
  const notes = new Map();
  for (const decision of ['approved', 'rejected']) {
    const directory = await optionalDirectory(inbox, decision);
    if (!directory) continue;
    for await (const [name, handle] of directory.entries()) {
      if (handle.kind !== 'file' || !/\.json$/i.test(name) || isTemporaryName(name)) continue;
      if (decision === 'rejected' && !/\.result\.json$/i.test(name)) continue;
      const file = await handle.getFile();
      if (file.size > MAX_INVOICE_JSON_BYTES) continue;
      const text = await file.text();
      let raw;
      try { raw = JSON.parse(text); } catch { continue; }
      if (typeof raw?.requestId === 'string' && decision === 'approved') approved.add(raw.requestId);
      if (raw?.schemaVersion !== 1 || raw.decision !== decision || !/\.result\.json$/i.test(name) ||
          !isLocalFileName(raw.originalFile) || !isLocalFileName(raw.archivedJson) ||
          raw.archivedJson.replace(/\.json$/i, '.result.json') !== name ||
          (raw.archivedPdf !== null && !isLocalFileName(raw.archivedPdf))) continue;
      if (decision === 'approved') completedApprovals.add(raw.requestId);
      const prior = notes.get(raw.originalFile) || [];
      prior.push({ ...raw, directory });
      notes.set(raw.originalFile, prior);
    }
  }
  return { approved, completedApprovals, notes };
}

async function readEntry(inbox, name, names) {
  const entry = { name, file: null, pdf: null, invoice: null, errors: [], previewable: false };
  try {
    entry.file = await (await inbox.getFileHandle(name)).getFile();
    const text = entry.file.size <= MAX_INVOICE_JSON_BYTES ? await entry.file.text() : null;
    Object.assign(entry, parsePoInvoiceText(text, entry.file.size));
    const pdfName = entry.invoice?.pdfFile;
    // Never consume another request or an unfinished file as a companion.
    if (!isLocalFileName(pdfName) || /\.json$/i.test(pdfName)) return entry;
    if (isTemporaryName(pdfName)) return names.has(pdfName) ? null : entry;
    entry.pdf = names.has(pdfName) ? await readOptionalFile(inbox, pdfName) : null;
    if (!entry.pdf) {
      const stem = pdfName.replace(/\.pdf$/i, '');
      const temporary = [pdfName + '.tmp', stem + '.tmp'];
      if ([...names].some(name => temporary.some(tmp => name === tmp || name.startsWith(tmp + '-') || name === tmp + '.pdf'))) return null;
      entry.errors.push(`Missing PDF "${pdfName}".`);
    } else if (entry.pdf.size > MAX_INVOICE_PDF_BYTES) {
      entry.errors.push('The PDF exceeds 25 MiB.');
    } else if (!/\.pdf$/i.test(pdfName) || await entry.pdf.slice(0, 5).text() !== '%PDF-') {
      entry.errors.push('The attachment must have a .pdf filename and begin with %PDF-.');
    } else {
      entry.previewable = true;
    }
  } catch (error) {
    entry.readError = error.message || 'Could not read the invoice files.';
    entry.errors.push(entry.readError);
  }
  return entry;
}

async function matchingDecision(entry, notes) {
  for (const note of notes || []) {
    if (note.sourceModified !== entry.file?.lastModified) continue;
    const json = await readOptionalFile(note.directory, note.archivedJson);
    if (!await sameBytes(entry.file, json)) continue;
    const archivedPdf = note.archivedPdf && await readOptionalFile(note.directory, note.archivedPdf);
    if (note.archivedPdf && !archivedPdf) continue;
    if (entry.pdf && !await sameBytes(entry.pdf, archivedPdf)) continue;
    return note;
  }
  return null;
}

async function readInbox(inbox) {
  const names = new Set();
  for await (const [name, handle] of inbox.entries()) {
    if (handle.kind === 'file') names.add(name);
  }
  const files = [...names].filter(name => /\.json$/i.test(name) && !isTemporaryName(name));
  const entries = [];
  const seen = new Map();
  if (!files.length) return entries;
  const { approved, completedApprovals, notes } = await archiveIndex(inbox);
  for (const name of files.sort((a, b) => a.localeCompare(b))) {
    const entry = await readEntry(inbox, name, names);
    if (!entry) continue;
    const id = entry.invoice?.requestId;
    if (approved.has(id)) entry.errors.push('This requestId is already in the approved folder.');
    if (seen.has(id)) entry.errors.push(`Duplicate requestId also appears in ${seen.get(id)}.`);
    if (typeof id === 'string' && !seen.has(id)) seen.set(id, name);
    entry.previouslyFiled = completedApprovals.has(id);
    entry.filed = entry.readError ? null : await matchingDecision(entry, notes.get(name));
    entries.push(entry);
  }
  return entries;
}

export async function listPoInvoiceFiles(options) {
  const inbox = await openInbox(options, 'read');
  return { folderExists: Boolean(inbox), entries: inbox ? await readInbox(inbox) : [] };
}

async function copyVerified(directory, name, file) {
  await writeFile(directory, name, file, true);
  if (!await sameBytes(file, await readOptionalFile(directory, name))) {
    throw new Error('Archive verification failed. The inbox files were kept.');
  }
}

// Leave room for the suffix and companion note on filesystems with a
// 255-byte component limit, including when the original uses Unicode.
function archiveStem(stem, ending) {
  const chars = Array.from(stem);
  while (chars.length && new Blob([chars.join(''), ending]).size > 255) chars.pop();
  return chars.join('');
}

function archiveNames(entry, suffix) {
  const stem = archiveStem(entry.name.slice(0, -5), suffix + '.result.json') + suffix;
  const archivedJson = stem + entry.name.slice(-5);
  let archivedPdf = entry.pdf?.name || null;
  if (archivedPdf && suffix) {
    const extension = archivedPdf.match(/\.[^.]{1,10}$/)?.[0] || '';
    const base = archivedPdf.slice(0, archivedPdf.length - extension.length);
    archivedPdf = archiveStem(base, suffix + extension) + suffix + extension;
  }
  return { archivedJson, archivedPdf, noteName: stem + '.result.json' };
}

async function fileDecision(inbox, entry, decision, details) {
  const directory = await inbox.getDirectoryHandle(decision, { create: true });
  const occupied = new Set();
  for await (const [name] of directory.entries()) occupied.add(name.toLowerCase());
  let names = archiveNames(entry, '');
  let suffix = Date.now();
  while (Object.values(names).some(name => name && occupied.has(name.toLowerCase()))) {
    names = archiveNames(entry, '.' + suffix++);
  }
  const { archivedJson, archivedPdf, noteName } = names;
  if (archivedPdf) await copyVerified(directory, archivedPdf, entry.pdf);
  await copyVerified(directory, archivedJson, entry.file);
  const note = {
    schemaVersion: 1, decision, decidedAt: new Date().toISOString(), originalFile: entry.name,
    sourceModified: entry.file.lastModified, archivedJson, archivedPdf, ...details,
  };
  await copyVerified(directory, noteName, new Blob([JSON.stringify(note, null, 2)]));
}

async function removeReviewed(inbox, entry, entries) {
  const verifyJson = async () => {
    if (!await sameBytes(entry.file, await readOptionalFile(inbox, entry.name))) throw changed();
  };
  await verifyJson();
  const pdfName = entry.invoice?.pdfFile;
  const shared = entries.some(other => other.name !== entry.name && other.invoice?.pdfFile === pdfName);
  if (isLocalFileName(pdfName) && !isTemporaryName(pdfName) && !/\.json$/i.test(pdfName)) {
    // A directory named like a PDF counts as a missing companion. Leave it in place.
    let latest;
    try {
      latest = await readOptionalFile(inbox, pdfName);
    } catch (error) {
      if (error.name !== 'TypeMismatchError' || entry.pdf) throw error;
      latest = null;
    }
    if (!await sameBytes(entry.pdf, latest)) throw changed();
    if (entry.pdf && !shared) await inbox.removeEntry(pdfName);
  }
  // JSON goes last. Its verified decision note lets a retry finish even if
  // the browser closed between the two removals.
  await verifyJson();
  await inbox.removeEntry(entry.name);
}

function invoiceFileKey(entry) {
  return entry.previewable ? checksumSha256(new Blob([entry.file, entry.pdf])) : null;
}

export async function reviewInvoiceEntry(entry, { pos, deletedPos }) {
  const analysis = typeof entry.invoice?.poNumber === 'string'
    ? analyzePoInvoice(entry.invoice, pos, deletedPos)
    : { blockers: [], warnings: [] };
  // Only the exact pair attached by an interrupted decision may finish filing.
  const attached = analysis.attachedPO?.documents.find(doc => doc.id === analysis.documentId);
  const savedKey = attached?.storage?.botInvoiceKey;
  const recovery = !entry.previouslyFiled && savedKey && savedKey === await invoiceFileKey(entry);
  return { ...analysis, blockers: [...entry.errors, ...analysis.blockers], recovery };
}

async function storeAndAttach(entry, po, { rootHandle, orgKey, vendors, updatePOs, reviewedPO }) {
  if (!reviewedPO || po.id !== reviewedPO.id || po.vendorId !== reviewedPO.vendorId) throw changed();
  const file = new File([entry.pdf], entry.invoice.pdfFile, { type: 'application/pdf' });
  const data = await blobToDataUrl(file);
  if (!data) throw new Error('The PDF could not be read for browser storage.');
  const botInvoiceKey = await invoiceFileKey(entry);
  if (!botInvoiceKey) throw new Error('Could not verify the invoice files for storage.');
  const storage = await storeVendorInvoiceFile({
    rootHandle, orgKey, po, file, botInvoiceKey, invoiceDate: entry.invoice.invoiceDate,
    vendor: vendors.find(v => String(v.id) === String(po.vendorId)),
  });
  const document = { name: file.name, data, storage, date: new Date().toISOString() };
  await updatePOs((current, deleted) => attachPoInvoice(current, deleted, entry.invoice, document, reviewedPO));
}

async function decide(options) {
  const { entry: reviewed, decision, readOrders } = options;
  if (!['approved', 'rejected'].includes(decision)) throw new Error('Invalid invoice decision.');
  const inbox = await openInbox(options, 'readwrite');
  const entries = inbox ? await readInbox(inbox) : [];
  const entry = entries.find(item => item.name === reviewed.name);
  if (!entry || !entry.file || entry.readError || !await sameBytes(reviewed.file, entry.file)
    || !await sameBytes(reviewed.pdf, entry.pdf)) throw changed();
  if (entry.filed) {
    if (entry.filed.decision !== decision) throw new Error(`These files were already ${entry.filed.decision}.`);
    await removeReviewed(inbox, entry, entries);
    return;
  }

  const { invoice } = entry;
  const { po, attachedPO, blockers, recovery } = await reviewInvoiceEntry(entry, await readOrders());
  const details = {};
  if (typeof invoice?.requestId === 'string' && invoice.requestId.length <= 100) details.requestId = invoice.requestId;
  if (decision === 'approved') {
    if (!recovery) {
      if (blockers.length) throw new Error(blockers.join(' '));
      await storeAndAttach(entry, po, options);
    }
    const owner = recovery ? attachedPO : po;
    Object.assign(details, { poId: owner.id, poNumber: owner.poNumber });
  } else {
    if (recovery) throw new Error('This invoice was attached. Finish filing it in approved.');
    details.reason = blockers.join(' ').slice(0, 2000) || 'Rejected by reviewer.';
  }
  try {
    await fileDecision(inbox, entry, decision, details);
    await removeReviewed(inbox, entry, entries);
  } catch (error) {
    if (decision === 'approved') throw new Error(`Invoice attached. Retry filing the request. ${error.message}`);
    throw error;
  }
}

// Serialize filesystem decisions between tabs. The IndexedDB update also
// rechecks the id, target and status against the latest committed orders.
export function decidePoInvoice(options, locks = navigator.locks) {
  return locks.request('timothy-po-invoice-intake', () => decide(options));
}
