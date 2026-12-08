import test from 'node:test';
import assert from 'node:assert/strict';
import { listPoDraftFiles, movePoDraftFile } from '../src/utils/documentStorage.js';
import { PO_DRAFT_MAX_FILE_BYTES } from '../src/utils/botPoDrafts.js';

class MemoryFile {
  kind = 'file';
  contents = new Blob();
  lastModified = 1;
  locked = false;

  constructor(name) { this.name = name; }

  async createWritable({ mode } = {}) {
    if (this.locked) throw new DOMException('File in use', 'NoModificationAllowedError');
    this.locked = mode === 'exclusive';
    let pending = new Blob();
    return {
      write: async data => { pending = new Blob([data]); },
      close: async () => {
        this.contents = pending;
        this.lastModified++;
        this.locked = false;
      },
      abort: async () => { this.locked = false; },
    };
  }

  async getFile() {
    const contents = this.contents;
    return { name: this.name, size: contents.size, lastModified: this.lastModified, text: () => contents.text() };
  }
}

class MemoryDirectory {
  kind = 'directory';
  children = new Map();

  constructor(name) { this.name = name; }

  async queryPermission() { return 'granted'; }
  async requestPermission() { return 'granted'; }
  async *entries() { yield* this.children; }

  getHandle(name, create, kind) {
    if (!this.children.has(name)) {
      if (!create) throw new DOMException(name, 'NotFoundError');
      this.children.set(name, kind === 'file' ? new MemoryFile(name) : new MemoryDirectory(name));
    }
    const handle = this.children.get(name);
    if (handle.kind !== kind) throw new DOMException(name, 'TypeMismatchError');
    return handle;
  }

  async getDirectoryHandle(name, { create = false } = {}) { return this.getHandle(name, create, 'directory'); }
  async getFileHandle(name, { create = false } = {}) { return this.getHandle(name, create, 'file'); }
  async removeEntry(name) {
    if (!this.children.delete(name)) throw new DOMException(name, 'NotFoundError');
  }
}

async function write(directory, name, text) {
  const handle = await directory.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
  return handle;
}

async function read(directory, name) {
  const handle = await directory.getFileHandle(name);
  return (await handle.getFile()).text();
}

async function setup() {
  const rootHandle = new MemoryDirectory('document-storage');
  const org = await rootHandle.getDirectoryHandle('timothys-toolbox', { create: true });
  const inbox = await org.getDirectoryHandle('po-drafts', { create: true });
  return { inbox, options: { rootHandle, orgKey: 'timothy' } };
}

const fileName = 'order.json';
const expectedText = '{ "requestId": "stock-123" }\n';
const details = { requestId: 'stock-123', poNumber: 'ACM-003', poId: 41 };

test('listing a missing organization or draft folder leaves it missing', async () => {
  const rootHandle = new MemoryDirectory('document-storage');
  const list = () => listPoDraftFiles({ rootHandle, orgKey: 'timothy' });
  assert.deepEqual(await list(), { folderExists: false, files: [] });
  assert.equal(rootHandle.children.size, 0);
  const org = await rootHandle.getDirectoryHandle('timothys-toolbox', { create: true });
  assert.deepEqual(await list(), { folderExists: false, files: [] });
  assert.equal(org.children.size, 0);
});

test('lists only inbox JSON files in filename order and reports oversize and unreadable files', async t => {
  const { inbox, options } = await setup();
  assert.deepEqual(await listPoDraftFiles(options), { folderExists: true, files: [] });
  await write(inbox, 'z.JSON', '{"id":2}');
  await write(inbox, 'a.json', '{"id":1}');
  await write(inbox, 'readme.txt', 'ignore');
  for (const name of ['approved', 'rejected', 'directory.json']) {
    const nested = await inbox.getDirectoryHandle(name, { create: true });
    await write(nested, 'archived.json', 'ignore');
  }
  const large = await write(inbox, 'big.json', 'x'.repeat(PO_DRAFT_MAX_FILE_BYTES + 1));
  const largeFile = await large.getFile();
  const readLargeText = t.mock.method(largeFile, 'text');
  t.mock.method(large, 'getFile', async () => largeFile);
  const unreadable = await write(inbox, 'broken.json', '{}');
  t.mock.method(unreadable, 'getFile', async () => { throw new Error('Unavailable offline'); });

  const { files, folderExists } = await listPoDraftFiles(options);
  assert.equal(folderExists, true);
  assert.deepEqual(files, [
    { name: 'a.json', size: 8, text: '{"id":1}', lastModified: 2 },
    { name: 'big.json', size: PO_DRAFT_MAX_FILE_BYTES + 1, text: null, lastModified: 2 },
    { name: 'broken.json', size: 0, text: null, lastModified: null, readError: 'Unavailable offline' },
    { name: 'z.JSON', size: 8, text: '{"id":2}', lastModified: 2 },
  ]);
  assert.equal(readLargeText.mock.callCount(), 0);
});

for (const decision of ['approved', 'rejected']) {
  test(`moves a draft to ${decision}, records its decision and preserves neighboring files`, async () => {
    const { inbox, options } = await setup();
    const otherOrg = await options.rootHandle.getDirectoryHandle('lobo', { create: true });
    await write(otherOrg, fileName, 'other organization');
    const archive = await inbox.getDirectoryHandle(decision, { create: true });
    await write(archive, 'older.json', 'archived content');
    await write(inbox, fileName, expectedText);
    await write(inbox, 'next.json', 'next draft');
    await write(inbox, 'keep.txt', 'keep');
    const decisionDetails = decision === 'approved' ? details : { requestId: details.requestId, reason: 'Already in stock' };
    const result = await movePoDraftFile({ ...options, fileName, expectedText, decision, details: decisionDetails });

    assert.deepEqual(result, { movedTo: `po-drafts/${decision}/order.json` });
    assert.equal(await read(archive, fileName), expectedText);
    const note = JSON.parse(await read(archive, 'order.result.json'));
    assert.equal(new Date(note.decidedAt).toISOString(), note.decidedAt);
    assert.deepEqual(note, { schemaVersion: 1, decision, decidedAt: note.decidedAt, originalFile: fileName, ...decisionDetails });
    assert.deepEqual([...archive.children.keys()].sort(), ['older.json', 'order.json', 'order.result.json']);
    assert.deepEqual([...inbox.children.keys()].sort(), [decision, 'keep.txt', 'next.json'].sort());
    assert.equal(await read(inbox, 'next.json'), 'next draft');
    assert.equal(await read(inbox, 'keep.txt'), 'keep');
    assert.equal(await read(archive, 'older.json'), 'archived content');
    assert.equal(await read(otherOrg, fileName), 'other organization');
  });
}

for (const collision of [fileName, 'order.result.json']) {
  test(`preserves an existing ${collision} and files the draft and its note under a new basename`, async () => {
    const { inbox, options } = await setup();
    const archive = await inbox.getDirectoryHandle('approved', { create: true });
    await write(archive, collision, 'older file');
    await write(inbox, fileName, expectedText);
    const { movedTo } = await movePoDraftFile({ ...options, fileName, expectedText, decision: 'approved', details });
    assert.match(movedTo, /^po-drafts\/approved\/order\.[^/]+\.json$/);
    const newName = movedTo.split('/').pop();
    assert.equal(await read(archive, newName), expectedText);
    assert.equal(JSON.parse(await read(archive, newName.replace(/\.json$/, '.result.json'))).poId, details.poId);
    assert.equal(await read(archive, collision), 'older file');
    assert.deepEqual([...inbox.children.keys()], ['approved']);
  });
}

test('refuses a move when the source text differs from the reviewed snapshot', async () => {
  const { inbox, options } = await setup();
  await write(inbox, fileName, 'edited');
  await assert.rejects(movePoDraftFile({ ...options, fileName, expectedText, decision: 'approved' }), /changed/i);
  assert.equal(await read(inbox, fileName), 'edited');
  assert.deepEqual([...inbox.children.keys()], [fileName]);
});

test('preserves a new version written while the archive copy was in progress', async t => {
  const { inbox, options } = await setup();
  await write(inbox, fileName, expectedText);
  const archive = await inbox.getDirectoryHandle('approved', { create: true });
  const getArchiveFile = archive.getFileHandle.bind(archive);
  t.mock.method(archive, 'getFileHandle', async (name, opts) => {
    if (name === fileName && opts?.create) await write(inbox, fileName, 'new version');
    return getArchiveFile(name, opts);
  });
  await assert.rejects(movePoDraftFile({ ...options, fileName, expectedText, decision: 'approved' }), /changed/i);
  assert.equal(await read(inbox, fileName), 'new version');
});

test('rejects invalid decisions and path separators before touching any files', async () => {
  const { inbox, options } = await setup();
  await write(inbox, fileName, expectedText);
  for (const [name, decision, error] of [
    [fileName, 'pending', /decision/i],
    ['sub/order.json', 'approved', /file name/i],
    ['..\\order.json', 'rejected', /file name/i],
  ]) {
    await assert.rejects(movePoDraftFile({ ...options, fileName: name, expectedText, decision }), error);
    assert.deepEqual([...inbox.children.keys()], [fileName]);
    assert.equal(await read(inbox, fileName), expectedText);
  }
});
