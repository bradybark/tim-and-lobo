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
    return new File([this.contents], this.name, { lastModified: this.lastModified, type: this.contents.type });
  }
}

export class MemoryDirectory {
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

export async function write(directory, name, text) {
  const handle = await directory.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
  return handle;
}

export async function read(directory, name) {
  const handle = await directory.getFileHandle(name);
  return (await handle.getFile()).text();
}
