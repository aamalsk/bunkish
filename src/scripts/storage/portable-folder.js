import { Capacitor, registerPlugin } from '@capacitor/core';
import { digest } from './portable-snapshots.js';

const NativeStorage = registerPlugin('PortableStorage');
const PATH = /^generations\/\d{16}-[a-f0-9-]{36}\/(snapshot|commit)\.json$/;

// Persist the browser's structured-cloneable directory handle, never just its display name.
async function browserDirectory(value) {
  if (!globalThis.indexedDB) return null;
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('bunkish-portable', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('handles');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('handles', value ? 'readwrite' : 'readonly');
      const store = transaction.objectStore('handles');
      const request = value ? store.put(value, 'directory') : store.get('directory');
      let result;
      request.onsuccess = () => { result = request.result; };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('Could not remember the folder.'));
    });
  } finally { db.close(); }
}

export function createPortableStorage({ platform = Capacitor.getPlatform(), plugin = NativeStorage,
  rememberDirectory = browserDirectory } = {}) {
  if (platform === 'android') {
    async function capabilities() {
      try {
        if ((await plugin.capabilities()).snapshots !== 2) throw new Error();
      } catch { throw new Error('Rebuild and install the updated Android app to use safe portable snapshots.'); }
    }
    return {
      native: true,
      async select() { await capabilities(); return plugin.requestDirectory(); },
      async read() { await capabilities(); return plugin.readDirectory(); },
      async write(files) { await capabilities(); await plugin.writeDirectory({ files }); },
    };
  }
  let directory = null;
  async function readDirectory() {
    directory ??= await rememberDirectory();
    if (!directory) return { connected: false, files: {} };
    if (directory.queryPermission && await directory.queryPermission({ mode: 'readwrite' }) !== 'granted') {
      throw new Error('Folder access was revoked. Reconnect the portable folder in Settings.');
    }
    const files = {};
    const errors = [];
    async function visit(current, prefix = '') {
      for await (const [name, handle] of current.entries()) {
        const path = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'directory') {
          if (prefix === '' && !['generations', 'semesters'].includes(name)) continue;
          await visit(handle, path);
        } else if (name.endsWith('.json')) {
          try { files[path] = await (await handle.getFile()).text(); }
          catch (error) {
            if (error.name === 'NotAllowedError' || error.name === 'SecurityError') throw error;
            files[path] = null;
            errors.push(path);
          }
        }
      }
    }
    await visit(directory);
    return { connected: true, location: directory.name, files, errors };
  }
  return {
    native: false,
    async select() {
      if (!globalThis.showDirectoryPicker) throw new Error('Folder access is not supported by this browser.');
      directory = await globalThis.showDirectoryPicker({ mode: 'readwrite' });
      await rememberDirectory(directory);
      return readDirectory();
    },
    read: readDirectory,
    async write(files) {
      if (!directory) throw new Error('Select a storage folder first.');
      const paths = Object.keys(files);
      const snapshotPath = paths.find(path => path.endsWith('/snapshot.json'));
      const commitPath = paths.find(path => path.endsWith('/commit.json'));
      if (paths.length !== 2 || !snapshotPath || !commitPath || paths.some(path => !PATH.test(path))
        || snapshotPath.replace('snapshot.json', 'commit.json') !== commitPath) throw new Error('Invalid snapshot paths.');
      const commit = JSON.parse(files[commitPath]);
      const snapshot = JSON.parse(files[snapshotPath]);
      const [, generation] = snapshotPath.split('/');
      if (commit.sha256 !== await digest(files[snapshotPath])) throw new Error('Invalid snapshot digest.');
      if (commit.format !== 'bunkish-snapshot-v2' || snapshot.format !== commit.format
        || commit.generation !== generation || snapshot.generation !== generation) throw new Error('Invalid snapshot metadata.');
      const generations = await directory.getDirectoryHandle('generations', { create: true });
      try {
        await generations.getDirectoryHandle(generation);
        throw new Error('This snapshot generation already exists.');
      } catch (error) { if (error.name !== 'NotFoundError') throw error; }
      const target = await generations.getDirectoryHandle(generation, { create: true });
      for (const path of [snapshotPath, commitPath]) {
        const handle = await target.getFileHandle(path.split('/').at(-1), { create: true });
        const writable = await handle.createWritable();
        try { await writable.write(files[path]); await writable.close(); }
        catch (error) { try { await writable.abort(); } catch { /* Original error is authoritative. */ } throw error; }
        if (await (await handle.getFile()).text() !== files[path]) throw new Error('Snapshot verification failed. Previous generations were preserved.');
      }
    },
  };
}

export const PORTABLE_FORMAT = 'bunkish-portable-folder';
