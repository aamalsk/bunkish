import { requireNativePlugin } from '../native-plugins.js';
import { createFileStorage } from './file-storage.js';
export function createAndroidStorage(plugin = requireNativePlugin('DatasetStorage')) {
  function connection(token, folder, location) {
    let entryCount;
    return { token, folder, location, storage: createFileStorage({
      async read() {
        const result = await plugin.read({ connection: token });
        entryCount = result.entries;
        return result.files;
      },
      get entryCount() { return entryCount; },
      apply: operation => plugin.apply({ ...operation, connection: token }),
    }) };
  }
  let active;
  let candidate;
  let uncertain = false;
  const unconfirmed = () => Object.assign(new Error('Confirm a data folder before using dataset data. The native connection could not be confirmed.'), { code: 'CONNECTION_UNCERTAIN' });
  async function current({ selected = false } = {}) {
    if (selected) {
      if (!candidate) throw new Error('No selected folder is awaiting recovery.');
      return candidate;
    }
    if (uncertain) throw unconfirmed();
    if (!active) {
      const status = await plugin.status();
      if (status.uncertain) { uncertain = true; throw unconfirmed(); }
      active = connection(status.connection, status.folder, status.folderLocation);
    }
    return active;
  }
  return {
    get location() { return active?.location ?? null; },
    get identity() { return active?.folder ?? active?.token ?? null; },
    get selectedIdentity() { return candidate?.folder ?? candidate?.token ?? null; },
    get uncertain() { return uncertain; },
    async load(options) { return (await current(options)).storage.load(); },
    async commit(files, options) { return (await current(options)).storage.commit(files, options); },
    async recover(options) { return (await current(options)).storage.recover(options); },
    async snapshot() { return (await current()).storage.snapshot(); },
    async isConfigured() { return (await plugin.status()).configured; },
    async select() {
      // Selection must not require access to the previously connected tree.
      const selected = await plugin.selectFolder();
      if (!selected?.cancelled) candidate = connection(selected.connection, selected.folder, selected.folderLocation);
      return selected;
    },
    async reject() {
      if (!candidate) return;
      const rejected = candidate;
      candidate = null;
      await plugin.discardFolder({ connection: rejected.token });
    },
    async accept(files) {
      if (!candidate) return;
      const selected = candidate;
      try { await plugin.acceptFolder({ connection: selected.token, files }); }
      catch (error) {
        // A lost bridge response may follow a durable switch. Reconcile the
        // native reference rather than continuing with the previous cache.
        let status;
        try { status = await plugin.status(); }
        catch { uncertain = true; throw unconfirmed(); }
        if (status.uncertain) { uncertain = true; throw unconfirmed(); }
        if (status.connection !== selected.token) throw error;
      }
      active = selected;
      candidate = null;
      uncertain = false;
    },
    async backup(files) { return plugin.createBackup({ files, connection: (await current()).token }); },
  };
}
