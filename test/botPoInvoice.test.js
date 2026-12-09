import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import {
  analyzePoInvoice, attachPoInvoice, MAX_INVOICE_JSON_BYTES, MAX_INVOICE_PDF_BYTES,
  parsePoInvoiceText, validatePoInvoice,
} from '../src/utils/botPoInvoices.js';
import { decidePoInvoice, listPoInvoiceFiles } from '../src/utils/poInvoiceStorage.js';
import { getStoredDocumentFile, walkDirectories } from '../src/utils/documentStorage.js';
import { mergePurchaseOrderEdit } from '../src/utils/purchaseOrders.js';
import {
  backupKeyDiffers, deletedPurchaseOrdersFromBackup, purchaseOrderBackupFields,
  purchaseOrdersFromBackup, restorePurchaseOrder, softDeletePurchaseOrder,
} from '../src/utils/purchaseOrderDeletion.js';
import { MemoryDirectory, read, write } from './helpers/memoryDirectory.js';

const minimal = {
  schemaVersion: 1, requestId: 'finance-001', org: 'timothy', createdBy: 'Business Finance',
  createdAt: '2026-11-24T15:30:00-05:00', poNumber: ' ex-001 ', invoiceDate: '2026-11-24', pdfFile: 'bill.pdf',
};
const optional = { invoiceNumber: 'INV-31', shipDate: '2026-11-22', carrier: 'Example Freight', tracking: 'TRACK-42' };
const full = { ...minimal, ...optional };
const vendor = { id: 8, name: { name: 'Example Vendor' } };
const po = {
  id: 31, vendorId: '8', poNumber: 'EX-001', termType: 'Net 30', status: 'Sent',
  totalAmount: 42, items: [{ sku: 'PART', qty: 2, unitPrice: 21 }], documents: [],
};
const pdf = '%PDF-1.7\nexample';
const doc = { name: 'bill.pdf', data: 'data:application/pdf;base64,JVBERi0=', date: minimal.createdAt, storage: { relativePath: 'invoice.pdf' } };
const jsonName = 'submission.json';

test('validates minimal and full invoice JSON and a real leap day', () => {
  for (const invoice of [minimal, full, { ...full, shipDate: '2024-02-29', pdfFile: 'Bill.PDF' }]) {
    assert.deepEqual(validatePoInvoice(invoice), { valid: true, errors: [] });
    assert.deepEqual(parsePoInvoiceText(JSON.stringify(invoice)), { invoice, errors: [] });
  }
  for (const [key] of Object.entries(minimal)) {
    const incomplete = { ...minimal };
    delete incomplete[key];
    assert.match(validatePoInvoice(incomplete).errors.join(' '), new RegExp(key));
  }
});

const badValues = [
  ['schemaVersion', '1'], ['extra', 1], ['status', 'Paid'], ['documents', []], ['org', 'lobo'],
  ['requestId', 'short'], ['requestId', '_invalid01'], ['requestId', 'x'.repeat(101)], ['requestId', 'bad/id-123'],
  ['createdAt', 0], ['createdAt', '2026-02-30T01:00:00Z'], ['createdAt', '2026-02-28T24:00:00Z'],
  ['createdAt', '2026-01-01T00:00:00'], ['createdAt', '2026-01-01T25:40:00Z'],
  ['invoiceDate', '2026-2-2'], ['invoiceDate', '2026-02-30'], ['invoiceDate', '2025-02-29'], ['invoiceDate', null],
  ['shipDate', 'tomorrow'], ['shipDate', '2026-11-31'], ['shipDate', 2],
  ['createdBy', []], ['createdBy', ' '], ['createdBy', 'x'.repeat(101)],
  ['poNumber', 31], ['poNumber', ' '], ['poNumber', 'x'.repeat(101)],
  ['invoiceNumber', null], ['invoiceNumber', 'x'.repeat(101)], ['carrier', true], ['carrier', '  '],
  ['tracking', {}], ['tracking', 'x'.repeat(201)],
  ['pdfFile', '../bill.pdf'], ['pdfFile', '..\\bill.pdf'], ['pdfFile', '/tmp/bill.pdf'],
  ['pdfFile', 'bad\u0000.pdf'], ['pdfFile', 'bill.txt'], ['pdfFile', 'bill.tmp.pdf'],
  ['pdfFile', 'bill.pdf '], ['pdfFile', null], ['pdfFile', 'p'.repeat(252) + '.pdf'],
];
test('reports each malformed field by name and rejects invalid, non-object and oversized JSON', () => {
  for (const [key, value] of badValues) {
    const { valid, errors } = validatePoInvoice({ ...full, [key]: value });
    assert.equal(valid, false, key);
    assert.match(errors.join(' '), new RegExp(key));
  }
  for (const text of ['null', '3', '[]', '"text"']) assert.match(parsePoInvoiceText(text).errors.join(' '), /JSON object/);
  assert.match(parsePoInvoiceText('{').errors.join(' '), /not valid JSON/);
  assert.match(parsePoInvoiceText(null, MAX_INVOICE_JSON_BYTES + 1).errors.join(' '), /64 KiB/);
});

test('PO matching is exact after case folding and trimming, including legacy deleted records', () => {
  assert.equal(analyzePoInvoice(minimal, [po]).po, po);
  for (const [active, deleted, reason] of [
    [[{ ...po, poNumber: 'EX-001-BO' }], [], /Unknown/],
    [[], [po], /Recently deleted/], [[po], [{ po }], /Recently deleted/],
    [[po, { ...po, id: 7 }], [], /Multiple/], [[{ ...po, status: 'Paid' }], [], /Paid/],
  ]) {
    assert.match(analyzePoInvoice(minimal, active, deleted).blockers.join(' '), reason);
    assert.throws(() => attachPoInvoice(active, deleted, minimal, doc, po), reason);
  }
  assert.throws(() => attachPoInvoice([{ ...po, id: 12 }], [], full, doc, po), /changed/);
  assert.throws(() => attachPoInvoice([{ ...po, vendorId: 3 }], [], full, doc, po), /changed/);
});

test('warns on invoice date and documents independently without blocking Attach', () => {
  for (const [fields, patterns] of [
    [{}, []], [{ invoiceDate: '2026-11-22' }, [/already has an invoice date/]],
    [{ documents: [doc] }, [/already has documents/]],
    [{ invoiceDate: '2026-11-22', documents: [doc] }, [/invoice date/, /documents/]],
  ]) {
    const { warnings, blockers } = analyzePoInvoice(minimal, [{ ...po, ...fields }]);
    assert.deepEqual(blockers, []);
    assert.equal(warnings.length, patterns.length);
    for (const pattern of patterns) assert.match(warnings.join(' '), pattern);
  }
});

test('attaches one invoice, uses current payment terms and preserves all other PO and inventory fields', () => {
  for (const [termType, termDays, dueDate, status] of [
    ['Net 30', 0, '2026-12-24', 'Sent'], ['Due on Receipt', 0, '2026-11-24', 'Received'],
    ['Custom', '11', '2026-12-05', 'Draft'],
  ]) {
    const order = { ...po, termType, termDays, status, invoiceDate: '2025-01-01', documents: [doc] };
    const other = { ...po, id: 99, poNumber: 'EX-002' };
    const orders = [order, other];
    const before = structuredClone(orders);
    const result = attachPoInvoice(orders, [], full, doc, po);
    assert.deepEqual(orders, before);
    assert.equal(result.length, 2);
    assert.equal(result[1], other);
    const attached = { ...doc, id: 'bot-invoice-finance-001', type: 'invoice' };
    assert.deepEqual(result[0], { ...order, ...optional, documents: [doc, attached], invoiceDate: full.invoiceDate, dueDate });
    assert.equal(result[0].items, order.items);
  }
});

test('omitted optional fields retain existing values and stay absent on older POs', () => {
  for (const order of [po, { ...po, ...optional }]) {
    const [updated] = attachPoInvoice([order], [], minimal, doc, po);
    for (const key of Object.keys(optional)) {
      assert.equal(Object.hasOwn(updated, key), Object.hasOwn(order, key));
      assert.equal(updated[key], order[key]);
    }
  }
});

test('a document request ID blocks replay against any active or deleted PO', () => {
  const [attached] = attachPoInvoice([po], [], full, doc, po);
  assert.throws(() => attachPoInvoice([attached], [], full, doc, po), /already attached/);
  const other = { ...po, id: 32, poNumber: 'EX-002' };
  const replay = { ...full, poNumber: other.poNumber };
  for (const [active, deleted] of [[[other, attached], []], [[other], [{ po: attached }]]]) {
    assert.throws(() => attachPoInvoice(active, deleted, replay, doc, other), /already attached/);
  }
});

test('a stale PO edit and the actual backup, import, sync and restore helpers preserve invoice metadata', () => {
  const [attached] = attachPoInvoice([po], [], full, doc, po);
  const edited = mergePurchaseOrderEdit(attached, { ...po, notes: 'Edited in another tab' });
  assert.deepEqual(edited, { ...attached, notes: 'Edited in another tab' });
  const deletable = { ...po, ...optional, id: 32, poNumber: 'EX-002' };
  const lists = softDeletePurchaseOrder([edited, deletable], [], deletable.id);
  const fields = purchaseOrderBackupFields(lists.pos, lists.deletedPos);
  const backup = JSON.parse(JSON.stringify({ version: 2, orgKey: 'timothy', ...fields }));
  for (const forced of [false, true]) {
    const active = purchaseOrdersFromBackup(backup, [], forced);
    const deleted = deletedPurchaseOrdersFromBackup(backup, [], forced);
    assert.deepEqual(active, [edited]);
    assert.deepEqual(restorePurchaseOrder(active, deleted, deletable.id).po, deletable);
    assert.throws(() => attachPoInvoice(active, deleted, full, doc, po), /already attached/);
  }
  for (const key of ['pos', 'deletedPOs']) assert.equal(backupKeyDiffers(backup, fields, key), false);
  for (const key of Object.keys(optional)) {
    assert.equal(backupKeyDiffers(backup, { pos: [{ ...edited, [key]: 'changed' }] }, 'pos'), true);
  }
  assert.deepEqual(restorePurchaseOrder([], [{ po: attached }], po.id).po, attached);
});

async function setup(t, invoice = full) {
  const rootHandle = new MemoryDirectory('document-storage');
  const inbox = await walkDirectories(rootHandle, ['timothys-toolbox', 'po-invoices'], true);
  const options = { rootHandle, orgKey: 'timothy' };
  const state = { pos: [structuredClone(po)], deletedPos: [] };
  const readOrders = async () => state;
  const updatePOs = async update => { state.pos = update(state.pos, state.deletedPos); };
  const entries = async () => (await listPoInvoiceFiles(options)).entries;
  // Node versions before 24 do not provide the browser's Web Locks API.
  let lastDecision = Promise.resolve();
  const locks = globalThis.navigator?.locks || {
    request(name, action) {
      const result = lastDecision.then(action);
      lastDecision = result.catch(() => {});
      return result;
    },
  };
  const decide = (entry, decision, overrides) => decidePoInvoice({
    ...options, entry, decision, reviewedPO: po, vendors: [vendor], readOrders, updatePOs, ...overrides,
  }, locks);
  // FileReader is a browser API. Use real Blob bytes for the embedded browser copy.
  class Reader {
    async readAsDataURL(blob) {
      this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
      this.onloadend();
    }
  }
  const previous = globalThis.FileReader;
  globalThis.FileReader = Reader;
  t.after(() => {
    if (previous) globalThis.FileReader = previous;
    else delete globalThis.FileReader;
  });
  await write(inbox, minimal.pdfFile, pdf);
  await write(inbox, jsonName, JSON.stringify(invoice));
  return { rootHandle, options, inbox, state, entries, decide };
}

test('a missing inbox is empty, and another org cannot read the Timothy inbox', async () => {
  const rootHandle = new MemoryDirectory('document-storage');
  assert.deepEqual(await listPoInvoiceFiles({ rootHandle, orgKey: 'timothy' }), { folderExists: false, entries: [] });
  assert.equal(rootHandle.children.size, 0);
  await assert.rejects(listPoInvoiceFiles({ rootHandle, orgKey: 'lobo' }), /Timothy/);
});

test('lists final JSON only, ignores standalone PDFs, and waits for a temporary PDF to finish', async t => {
  const { inbox, entries } = await setup(t);
  await write(inbox, 'z.json.tmp', '{}');
  await write(inbox, 'z.tmp.json', '{}');
  await write(inbox, 'unclaimed.pdf', pdf);
  await inbox.removeEntry('bill.pdf');
  for (const temp of ['bill.pdf.tmp', 'bill.tmp', 'bill.tmp.pdf', 'bill.pdf.tmp-in-progress']) {
    await write(inbox, temp, 'partial');
    assert.deepEqual(await entries(), []);
    await inbox.removeEntry(temp);
  }
  await write(inbox, 'bill.pdf', pdf);
  const [entry] = await entries();
  assert.deepEqual((await entries()).map(e => e.name), [jsonName]);
  assert.deepEqual(entry.errors, []);
  assert.equal(entry.previewable, true);
});

for (const [problem, reason] of [
  ['unknown PO', /Unknown PO/], ['deleted PO', /Recently deleted/], ['Paid PO', /Paid/],
  ['wrong org', /org must/], ['invalid JSON', /valid JSON/], ['missing PDF', /Missing PDF/],
  ['non-PDF magic', /%PDF-/], ['non-PDF name', /\.pdf filename/], ['oversized JSON', /64 KiB/],
  ['oversized PDF', /25 MiB/], ['unsafe PDF path', /no paths/],
]) {
  test(`blocks Attach and archives a rejection for ${problem} without updating POs`, async t => {
    const { inbox, state, entries, decide } = await setup(t);
    if (problem === 'unknown PO') state.pos = [];
    if (problem === 'deleted PO') { state.pos = []; state.deletedPos = [{ po }]; }
    if (problem === 'Paid PO') state.pos = [{ ...po, status: 'Paid' }];
    if (problem === 'wrong org') await write(inbox, jsonName, JSON.stringify({ ...full, org: 'lobo' }));
    if (problem === 'invalid JSON') await write(inbox, jsonName, '{');
    if (problem === 'missing PDF') await inbox.removeEntry('bill.pdf');
    if (problem === 'non-PDF magic') await write(inbox, 'bill.pdf', 'fake');
    if (problem === 'non-PDF name') {
      await write(inbox, 'bill.txt', pdf);
      await write(inbox, jsonName, JSON.stringify({ ...full, pdfFile: 'bill.txt' }));
    }
    if (problem === 'unsafe PDF path') await write(inbox, jsonName, JSON.stringify({ ...full, pdfFile: '../bill.pdf' }));
    if (problem === 'oversized JSON') await write(inbox, jsonName, ' '.repeat(MAX_INVOICE_JSON_BYTES + 1));
    if (problem === 'oversized PDF') await write(inbox, 'bill.pdf', new Blob([pdf, new Uint8Array(MAX_INVOICE_PDF_BYTES)]));
    const [entry] = await entries();
    const before = structuredClone(state);
    const original = await read(inbox, jsonName);
    await assert.rejects(decide(entry, 'approved'), reason);
    await decide(entry, 'rejected', { updatePOs: () => assert.fail('Reject attempted a PO write') });
    const archive = await inbox.getDirectoryHandle('rejected');
    assert.deepEqual(state, before);
    assert.equal(await read(archive, jsonName), original);
    const note = JSON.parse(await read(archive, 'submission.result.json'));
    assert.match(note.reason, reason);
    assert.equal(inbox.children.has(jsonName), false);
    if (entry.pdf) {
      assert.equal(inbox.children.has(entry.pdf.name), false);
      assert.equal((await (await archive.getFileHandle(note.archivedPdf)).getFile()).size, entry.pdf.size);
    } else if (problem !== 'missing PDF') assert.equal(await read(inbox, 'bill.pdf'), pdf);
  });
}

test('concurrent Attach clicks file once, preserve collisions, store original PDF and embed the browser copy', async t => {
  const { rootHandle, inbox, state, entries, decide } = await setup(t);
  const archive = await inbox.getDirectoryHandle('approved', { create: true });
  for (const name of [jsonName, 'bill.pdf', 'submission.result.json']) await write(archive, name, 'older file');
  const [entry] = await entries();
  const clicks = await Promise.allSettled([decide(entry, 'approved'), decide(entry, 'approved')]);
  assert.deepEqual(clicks.map(c => c.status).sort(), ['fulfilled', 'rejected']);
  assert.deepEqual(await entries(), []);
  assert.equal(state.pos.length, 1);
  const [order] = state.pos;
  assert.equal(order.documents.length, 1);
  assert.deepEqual(order.items, po.items);
  assert.equal(order.status, po.status);
  const [document] = order.documents;
  assert.deepEqual(Object.keys(document).sort(), ['data', 'date', 'id', 'name', 'storage', 'type']);
  assert.equal(document.type, 'invoice');
  assert.equal(document.name, 'bill.pdf');
  assert.equal(document.data, 'data:application/pdf;base64,' + Buffer.from(pdf).toString('base64'));
  assert.equal(await (await getStoredDocumentFile(rootHandle, document.storage)).text(), pdf);
  assert.deepEqual(document.storage.routing, {
    organization: 'timothys-toolbox', partyType: 'vendors', partyId: vendor.id, direction: 'incoming',
    documentType: 'invoices', area: 'originals', recordId: po.id, recordLabel: 'invoice-EX-001', businessDate: full.invoiceDate,
  });
  const noteName = [...archive.children.keys()].find(name => /^submission\.\d+\.result\.json$/.test(name));
  const note = JSON.parse(await read(archive, noteName));
  assert.equal(note.poId, po.id);
  assert.equal(note.requestId, full.requestId);
  assert.equal(await read(archive, note.archivedJson), JSON.stringify(full));
  assert.equal(await read(archive, note.archivedPdf), pdf);
  for (const name of [jsonName, 'bill.pdf', 'submission.result.json']) assert.equal(await read(archive, name), 'older file');
});

test('blocks same-folder and approved-folder duplicates even after restoring a pre-attachment backup', async t => {
  const { inbox, entries, decide } = await setup(t);
  await write(inbox, 'z.json', JSON.stringify(full));
  let [, second] = await entries();
  assert.match(second.errors.join(' '), /Duplicate requestId/);
  await assert.rejects(decide(second, 'approved'), /Duplicate requestId/);
  await decide(second, 'rejected');
  assert.equal(await read(inbox, 'bill.pdf'), pdf, 'first request still owns the shared PDF');
  const archive = await inbox.getDirectoryHandle('approved', { create: true });
  await write(archive, 'old.json', JSON.stringify(full));
  [second] = await entries();
  assert.match(second.errors.join(' '), /approved folder/);
  await assert.rejects(decide(second, 'approved'), /approved folder/);
});

test('retry after an IndexedDB failure reuses the stored original and commits exactly one document', async t => {
  const { rootHandle, inbox, entries, decide, state } = await setup(t);
  const [entry] = await entries();
  await assert.rejects(decide(entry, 'approved', { updatePOs: async () => { throw new Error('Database full'); } }), /Database full/);
  assert.deepEqual(state.pos, [po]);
  assert.equal(await read(inbox, 'bill.pdf'), pdf);
  assert.equal(inbox.children.has('approved'), false);
  const originals = await walkDirectories(rootHandle, ['timothys-toolbox', 'vendors', '2026', 'incoming-invoices', '31', 'originals']);
  const [stored] = originals.children.values();
  const version = stored.lastModified;
  await decide(entry, 'approved');
  assert.equal(stored.lastModified, version);
  assert.equal(originals.children.size, 1);
  assert.equal(state.pos[0].documents.length, 1);
});

test('rechecks Paid inside the PO mutation and keeps the reviewed files on a concurrent change', async t => {
  const { inbox, entries, decide, state } = await setup(t);
  const [entry] = await entries();
  await assert.rejects(decide(entry, 'approved', { updatePOs: async update => {
    state.pos = [{ ...po, status: 'Paid' }];
    state.pos = update(state.pos, []);
  } }), /Paid/);
  assert.deepEqual(state.pos[0].documents, []);
  assert.equal(await read(inbox, jsonName), JSON.stringify(full));
  assert.equal(await read(inbox, 'bill.pdf'), pdf);
});

test('handles an archive write failure after attach, including a replay with changed contents', async t => {
  const { inbox, entries, decide, state } = await setup(t);
  const [entry] = await entries();
  const archive = await inbox.getDirectoryHandle('approved', { create: true });
  const getHandle = archive.getFileHandle.bind(archive);
  t.mock.method(archive, 'getFileHandle', async (name, options) => {
    if (name === jsonName && options?.create) throw new Error('Disk full');
    return getHandle(name, options);
  });
  await assert.rejects(decide(entry, 'approved'), /Invoice attached.*Disk full/);
  assert.equal(state.pos[0].documents.length, 1);
  assert.equal(await read(inbox, 'bill.pdf'), pdf);
  archive.getFileHandle.mock.restore();
  await write(inbox, 'bill.pdf', '%PDF-other');
  await assert.rejects(decide((await entries())[0], 'approved'), /already attached/);
  await write(inbox, 'bill.pdf', pdf);
  await decide((await entries())[0], 'approved', { updatePOs: () => assert.fail('Duplicate PO write') });
  assert.equal(state.pos[0].documents.length, 1);
  assert.deepEqual(await entries(), []);
});

for (const decision of ['approved', 'rejected']) {
  test(`resumes ${decision} after interruption between the two removals`, async t => {
    const { inbox, state, entries, decide } = await setup(t);
    const remove = inbox.removeEntry.bind(inbox);
    t.mock.method(inbox, 'removeEntry', async name => {
      if (name === jsonName) throw new Error('Unavailable');
      return remove(name);
    });
    await assert.rejects(decide((await entries())[0], decision), /Unavailable/);
    assert.equal(inbox.children.has('bill.pdf'), false);
    assert.equal(inbox.children.has(jsonName), true);
    inbox.removeEntry.mock.restore();
    const [entry] = await entries();
    assert.equal(entry.filed.decision, decision);
    await decide(entry, decision, { updatePOs: () => assert.fail('Unexpected write during cleanup') });
    assert.deepEqual(await entries(), []);
    assert.equal(state.pos[0].documents.length, decision === 'approved' ? 1 : 0);
    const archive = await inbox.getDirectoryHandle(decision);
    assert.equal(archive.children.size, 3);
    assert.equal(await read(archive, 'bill.pdf'), pdf);
  });
}

test('leaves changed source files intact before a decision and during archiving', async t => {
  const { inbox, entries, decide } = await setup(t);
  const [first] = await entries();
  await write(inbox, 'bill.pdf', '%PDF-edited');
  await assert.rejects(decide(first, 'approved'), /changed/);
  const [second] = await entries();
  const archive = await inbox.getDirectoryHandle('rejected', { create: true });
  const getHandle = archive.getFileHandle.bind(archive);
  t.mock.method(archive, 'getFileHandle', async (name, options) => {
    if (options?.create && name === jsonName) await write(inbox, jsonName, 'new version');
    return getHandle(name, options);
  });
  await assert.rejects(decide(second, 'rejected'), /changed/);
  assert.equal(await read(inbox, jsonName), 'new version');
  assert.equal(await read(inbox, 'bill.pdf'), '%PDF-edited');
});

test('a replay of a filed pair is blocked and a separate request can reuse the original PDF name', async t => {
  const { rootHandle, inbox, entries, decide, state } = await setup(t);
  const [first] = await entries();
  await decide(first, 'approved');
  await write(inbox, 'copy.json', JSON.stringify(full));
  await write(inbox, 'bill.pdf', pdf);
  const [replay] = await entries();
  await assert.rejects(decide(replay, 'approved'), /approved folder/);
  await decide(replay, 'rejected');
  assert.equal(state.pos[0].documents.length, 1);

  const different = '%PDF-different';
  await write(inbox, jsonName, JSON.stringify({ ...minimal, requestId: 'finance-002' }));
  await write(inbox, 'bill.pdf', different);
  await decide((await entries())[0], 'approved');
  const [oldDoc, newDoc] = state.pos[0].documents;
  assert.notEqual(oldDoc.storage.relativePath, newDoc.storage.relativePath);
  assert.notEqual(oldDoc.storage.manifestPath, newDoc.storage.manifestPath);
  assert.equal(await (await getStoredDocumentFile(rootHandle, oldDoc.storage)).text(), pdf);
  assert.equal(await (await getStoredDocumentFile(rootHandle, newDoc.storage)).text(), different);
});

test('filing handles maximum-length names and leaves a colliding archive directory intact', async t => {
  const { inbox, entries, decide } = await setup(t);
  const json = 'é'.repeat(125) + '.json';
  const filename = 'p'.repeat(251) + '.pdf';
  await inbox.removeEntry(jsonName);
  await write(inbox, json, JSON.stringify({ ...full, pdfFile: filename }));
  await write(inbox, filename, pdf);
  const archive = await inbox.getDirectoryHandle('rejected', { create: true });
  await archive.getDirectoryHandle(filename, { create: true });
  await decide((await entries())[0], 'rejected');
  const names = [...archive.children.keys()];
  assert.ok(names.every(name => new Blob([name]).size <= 255));
  const note = JSON.parse(await read(archive, names.find(name => name.endsWith('.result.json'))));
  assert.equal(note.originalFile, json);
  assert.equal(await read(archive, note.archivedPdf), pdf);
  assert.equal(JSON.parse(await read(archive, note.archivedJson)).pdfFile, filename);
  assert.equal(archive.children.get(filename).kind, 'directory');
});

test('keeps both sources if the archived PDF bytes fail verification', async t => {
  const { inbox, entries, decide } = await setup(t);
  const archive = await inbox.getDirectoryHandle('rejected', { create: true });
  const getHandle = archive.getFileHandle.bind(archive);
  t.mock.method(archive, 'getFileHandle', async (name, options) => {
    const handle = await getHandle(name, options);
    if (name === full.pdfFile && !options?.create) {
      return { getFile: async () => new File(['damaged'], name) };
    }
    return handle;
  });
  await assert.rejects(decide((await entries())[0], 'rejected'), /verification failed/);
  assert.equal(await read(inbox, full.pdfFile), pdf);
  assert.equal(await read(inbox, jsonName), JSON.stringify(full));
});
