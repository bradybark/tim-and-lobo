import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryDirectory, read, write } from './helpers/memoryDirectory.js';
import { ORDER_DRAFT_MAX_FILE_BYTES } from '../src/utils/botLoboOrderDrafts.js';
import {
  getOrderDraftFolderPath, listOrderDraftFiles, moveOrderDraftFile, ORDER_DRAFTS_FOLDER,
} from '../src/utils/documentStorage.js';
import { decideOrderDraft } from '../src/utils/orderDraftStorage.js';

const draft = {
  schemaVersion: 1, requestId: 'example-0001', createdBy: 'Example bot', createdAt: '2026-03-01T12:00:00Z',
  org: 'lobo', customerId: '42', customer_po_number: 'PO-2026-0001',
  lines: [{ sku: 'EXAMPLE-1', qty: 2, unitPrice: 10 }],
};
const fileName = 'example.json';
const expectedText = JSON.stringify(draft, null, 2) + '\n';

async function setup() {
  const rootHandle = new MemoryDirectory('document-storage');
  const org = await rootHandle.getDirectoryHandle('lobo', { create: true });
  const inbox = await org.getDirectoryHandle('order-drafts', { create: true });
  await write(inbox, fileName, expectedText);
  const options = { rootHandle, orgKey: 'lobo' };
  const [file] = (await listOrderDraftFiles(options)).files;
  let orders = [{ id: 500, isPaid: true }];
  const readOrders = async () => structuredClone(orders);
  const updateOrders = async change => { orders = change(orders); };
  const context = {
    customers: [{ id: 42, company: 'Example Customer' }], settings: [{ sku: 'EXAMPLE-1' }], idBase: 500,
  };
  const decide = (overrides = {}) => decideOrderDraft({
    ...options, file, context, readOrders, updateOrders, decision: 'approved', ...overrides,
  });
  return { inbox, org, options, decide, readOrders, updateOrders };
}

test('missing Lobo and order-drafts folders are empty and never created while listing', async () => {
  const rootHandle = new MemoryDirectory('document-storage');
  const list = () => listOrderDraftFiles({ rootHandle, orgKey: 'lobo' });
  assert.equal(ORDER_DRAFTS_FOLDER, 'order-drafts');
  assert.equal(getOrderDraftFolderPath(rootHandle, 'lobo'), 'document-storage/lobo/order-drafts');
  assert.deepEqual(await list(), { folderExists: false, files: [] });
  assert.equal(rootHandle.children.size, 0);
  const org = await rootHandle.getDirectoryHandle('lobo', { create: true });
  assert.deepEqual(await list(), { folderExists: false, files: [] });
  assert.equal(org.children.size, 0);
});

test('intake is restricted to the Lobo inbox and lists only direct JSON files in order', async t => {
  const { inbox, org, options } = await setup();
  const other = { ...options, orgKey: 'timothy' };
  await assert.rejects(listOrderDraftFiles(other), /only available for Lobo/);
  await assert.rejects(moveOrderDraftFile({ ...other, fileName, expectedText, decision: 'approved' }), /only available for Lobo/);
  await write(await org.getDirectoryHandle('po-drafts', { create: true }), fileName, 'unrelated');
  await write(inbox, 'next.tmp', 'unfinished');
  for (const name of ['approved', 'rejected', 'directory.json']) {
    await write(await inbox.getDirectoryHandle(name, { create: true }), 'archived.json', 'archived');
  }
  await write(inbox, 'a.JSON', '{}');
  const large = await write(inbox, 'large.json', 'x'.repeat(ORDER_DRAFT_MAX_FILE_BYTES + 1));
  const largeFile = await large.getFile();
  const readText = t.mock.method(largeFile, 'text');
  t.mock.method(large, 'getFile', async () => largeFile);
  const broken = await write(inbox, 'unreadable.json', '{}');
  t.mock.method(broken, 'getFile', async () => { throw new Error('Unavailable'); });
  const { files } = await listOrderDraftFiles(options);
  assert.deepEqual(files.map(file => file.name), ['a.JSON', fileName, 'large.json', 'unreadable.json']);
  assert.equal(files[1].text, expectedText);
  assert.equal(files[2].text, null);
  assert.equal(readText.mock.callCount(), 0);
  assert.equal(files[3].readError, 'Unavailable');
});

for (const decision of ['approved', 'rejected']) {
  test(`Lobo ${decision} preserves the JSON, records the decision and leaves neighboring files alone`, async () => {
    const { inbox, options, decide, readOrders } = await setup();
    await write(inbox, 'next.json', 'another draft');
    const otherOrg = await options.rootHandle.getDirectoryHandle('timothys-toolbox', { create: true });
    await write(otherOrg, fileName, 'another organization');
    const result = await decide({ decision, reason: '  Example reason  ' });
    assert.equal(result.movedTo, `order-drafts/${decision}/${fileName}`);
    const archive = await inbox.getDirectoryHandle(decision);
    assert.equal(await read(archive, fileName), expectedText);
    const note = JSON.parse(await read(archive, 'example.result.json'));
    const details = decision === 'approved'
      ? { orderId: 501, poNumber: draft.customer_po_number }
      : { reason: 'Example reason' };
    assert.deepEqual(note, {
      schemaVersion: 1, decision, originalFile: fileName, decidedAt: new Date(note.decidedAt).toISOString(),
      requestId: draft.requestId, ...details,
    });
    assert.equal(inbox.children.has(fileName), false);
    assert.equal(await read(inbox, 'next.json'), 'another draft');
    assert.equal(await read(otherOrg, fileName), 'another organization');
    const orders = await readOrders();
    assert.deepEqual(orders[0], { id: 500, isPaid: true });
    assert.equal(orders.length, decision === 'approved' ? 2 : 1);
    if (decision === 'approved') {
      assert.equal(orders[1].sourceRequestId, draft.requestId);
      assert.equal(orders[1].id, note.orderId);
    }
  });
}

for (const collision of [fileName, 'example.result.json']) {
  test(`a collision with ${collision} gives the draft and note the same unique suffix`, async () => {
    const { inbox, decide } = await setup();
    const archive = await inbox.getDirectoryHandle('rejected', { create: true });
    await write(archive, collision, 'keep this');
    const { movedTo } = await decide({ decision: 'rejected' });
    assert.match(movedTo, /^order-drafts\/rejected\/example\.\d+\.json$/);
    const newName = movedTo.split('/').pop();
    assert.equal(await read(archive, newName), expectedText);
    assert.equal(JSON.parse(await read(archive, newName.replace(/\.json$/, '.result.json'))).reason, '');
    assert.equal(await read(archive, collision), 'keep this');
  });
}

test('invalid decisions, paths and an absent reviewed snapshot cannot move a draft', async () => {
  const { inbox, options } = await setup();
  for (const overrides of [{ decision: 'pending' }, { fileName: '../example.json' }, { fileName: '..\\example.json' }, { expectedText: null }]) {
    await assert.rejects(moveOrderDraftFile({ ...options, decision: 'approved', fileName, expectedText, ...overrides }));
  }
  assert.deepEqual([...inbox.children.keys()], [fileName]);
  assert.equal(await read(inbox, fileName), expectedText);
});

test('a changed or missing draft blocks creation before the transaction', async () => {
  const { inbox, decide, readOrders } = await setup();
  await write(inbox, fileName, 'new version');
  await assert.rejects(decide(), /changed/i);
  await assert.rejects(decide({ decision: 'rejected' }), /changed/i);
  assert.equal(await read(inbox, fileName), 'new version');
  await inbox.removeEntry(fileName);
  await assert.rejects(decide(), { name: 'NotFoundError' });
  assert.equal((await readOrders()).length, 1);
});

test('a disconnected folder, invalid draft or failed database save leaves the original in place', async t => {
  const { inbox, options, decide, readOrders } = await setup();
  const permission = t.mock.method(options.rootHandle, 'queryPermission', async () => 'denied');
  await assert.rejects(decide(), /permission/i);
  permission.mock.restore();
  await assert.rejects(decide({ file: { name: fileName, text: '{}' } }), /schemaVersion/);
  await assert.rejects(decide({ updateOrders: async () => { throw new Error('Save failed'); } }), /Save failed/);
  assert.equal((await readOrders()).length, 1);
  assert.deepEqual([...inbox.children.keys()], [fileName]);
});

test('read-back must confirm both the order ID and request before filing', async () => {
  for (const orders of [[], [{ id: 501 }], [{ id: 502, sourceRequestId: draft.requestId }]]) {
    const { inbox, decide } = await setup();
    await assert.rejects(decide({ readOrders: async () => orders }), /verify/);
    assert.equal(await read(inbox, fileName), expectedText);
    assert.equal(inbox.children.has('approved'), false);
  }
});

test('another window approving during review is detected inside the append transaction', async () => {
  const { inbox, decide, readOrders, updateOrders } = await setup();
  const existing = { id: 502, sourceRequestId: draft.requestId, poNumber: draft.customer_po_number };
  await updateOrders(current => [...current, existing]);
  assert.deepEqual(await decide(), { alreadyApproved: true, order: existing });
  assert.equal(await read(inbox, fileName), expectedText);
  await assert.rejects(decide({ decision: 'rejected' }), /already approved/);
  await decide({ approvedOrder: existing, updateOrders: assert.fail });
  assert.deepEqual(await readOrders(), [{ id: 500, isPaid: true }, existing]);
  const archive = await inbox.getDirectoryHandle('approved');
  assert.equal(JSON.parse(await read(archive, 'example.result.json')).orderId, 502);
});

test('a failed decision note leaves an approved draft recoverable without saving again', async t => {
  const { inbox, decide, readOrders } = await setup();
  const archive = await inbox.getDirectoryHandle('approved', { create: true });
  const getHandle = archive.getFileHandle.bind(archive);
  const blocked = t.mock.method(archive, 'getFileHandle', async (name, opts) => {
    if (opts?.create && name.endsWith('.result.json')) throw new Error('Note unavailable');
    return getHandle(name, opts);
  });
  await assert.rejects(decide(), /was saved.*Note unavailable/);
  blocked.mock.restore();
  const approvedOrder = (await readOrders())[1];
  assert.equal(await read(inbox, fileName), expectedText);
  assert.equal((await decide()).alreadyApproved, true);
  await decide({ approvedOrder, updateOrders: assert.fail });
  assert.equal((await readOrders()).length, 2);
  assert.equal(inbox.children.has(fileName), false);
  const note = [...archive.children.keys()].find(name => name.endsWith('.result.json'));
  assert.equal(JSON.parse(await read(archive, note)).orderId, approvedOrder.id);
});

test('recovery never recreates an order that disappeared', async () => {
  const { inbox, decide } = await setup();
  await assert.rejects(decide({ approvedOrder: { id: 501 }, updateOrders: assert.fail }), /verify/);
  assert.equal(await read(inbox, fileName), expectedText);
});

test('a failed copy check or a concurrent edit during archiving keeps the source file', async t => {
  for (const edit of [false, true]) {
    const { inbox, decide } = await setup();
    const archive = await inbox.getDirectoryHandle('rejected', { create: true });
    const getHandle = archive.getFileHandle.bind(archive);
    t.mock.method(archive, 'getFileHandle', async (name, opts) => {
      const handle = await getHandle(name, opts);
      if (name === fileName && !opts?.create) {
        if (edit) await write(inbox, fileName, 'replacement');
        else await write(archive, fileName, 'corrupt copy');
      }
      return handle;
    });
    await assert.rejects(decide({ decision: 'rejected' }), edit ? /changed while/ : /did not match/);
    assert.equal(await read(inbox, fileName), edit ? 'replacement' : expectedText);
  }
});

test('a corrupt decision note keeps the reviewed file in the inbox', async t => {
  const { inbox, decide } = await setup();
  const archive = await inbox.getDirectoryHandle('rejected', { create: true });
  const getHandle = archive.getFileHandle.bind(archive);
  t.mock.method(archive, 'getFileHandle', async (name, options) => {
    const handle = await getHandle(name, options);
    if (name.endsWith('.result.json') && !options?.create) await write(archive, name, 'corrupt');
    return handle;
  });
  await assert.rejects(decide({ decision: 'rejected' }), /verify the draft decision note/);
  assert.equal(await read(inbox, fileName), expectedText);
});
