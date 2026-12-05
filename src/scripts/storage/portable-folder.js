import { Capacitor, registerPlugin } from '@capacitor/core';

const NativeStorage = registerPlugin('PortableStorage');
const FORMAT = 'bunkish-portable-folder';

export function createPortableStorage({ platform = Capacitor.getPlatform(), plugin = NativeStorage } = {}) {
  if (platform === 'android') {
    return {
      native: true,
      async select() {
        const result = await plugin.requestDirectory();
        return { connected: true, files: result.files ?? {}, location: result.location };
      },
      async read() {
        const result = await plugin.readDirectory();
        return { connected: result.connected, files: result.files ?? {}, location: result.location };
      },
      async write(files) {
        await plugin.writeDirectory({ files });
      },
    };
  }

  let directory = null;
  async function selectDirectory() {
    if (!globalThis.showDirectoryPicker) throw new Error('Folder access is not supported by this browser.');
    directory = await globalThis.showDirectoryPicker({ mode: 'readwrite' });
    return directory;
  }
  async function readDirectory(root = directory) {
    if (!root) return {};
    const files = {};
    async function visit(current, prefix = '') {
      for await (const [name, handle] of current.entries()) {
        if (name.startsWith('.')) continue;
        const path = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'file') files[path] = await (await handle.getFile()).text();
        else if (handle.kind === 'directory') await visit(handle, path);
      }
    }
    await visit(root);
    return files;
  }
  async function writeDirectory(files, root = directory) {
    if (!root) throw new Error('Select a storage folder first.');
    for (const [path, content] of Object.entries(files)) {
      const parts = path.split('/');
      const name = parts.pop();
      let parent = root;
      for (const part of parts) parent = await parent.getDirectoryHandle(part, { create: true });
      const handle = await parent.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(content);
      await writable.close();
    }
  }
  return {
    native: false,
    async select() {
      await selectDirectory();
      return { connected: true, files: await readDirectory(), location: directory.name };
    },
    async read() {
      return { connected: Boolean(directory), files: await readDirectory(), location: directory?.name };
    },
    async write(files) {
      await writeDirectory(files);
    },
  };
}

export const PORTABLE_FORMAT = FORMAT;
