import { registerPlugin } from '@capacitor/core';
import { createFileStorage } from './file-storage.js';
const Native = registerPlugin('DatasetStorage');
export function createAndroidStorage(plugin = Native) {
  function connection(token, folder) {
    return { token, folder, storage: createFileStorage({
      async read() { return (await plugin.read({ connection: token })).files; },
      apply: operation => plugin.apply({ ...operation, connection: token }),
    }) };
  }
  let active;
  let candidate;
  let uncertain = false;
  const unconfirmed = () => Object.assign(new Error('Confirm a data folder before using dataset data. The native connection could not be confirmed.'), { code: 'CONNECTION_UNCERTAIN' });
  async function current() {
    if (candidate) return candidate;
    if (uncertain) throw unconfirmed();
    if (!active) {
      const status = await plugin.status();
      if (status.uncertain) { uncertain = true; throw unconfirmed(); }
      active = connection(status.connection, status.folder);
    }
    return active;
  }
  return {
    get identity() { return active?.folder ?? active?.token ?? null; },
    get uncertain() { return uncertain; },
    async load() { return (await current()).storage.load(); },
    async commit(...args) { return (await current()).storage.commit(...args); },
    async recover() { return (await current()).storage.recover(); },
    async snapshot() { return (await current()).storage.snapshot(); },
    async isConfigured() { return (await plugin.status()).configured; },
    async select() {
      // Selection must not require access to the previously connected tree.
      const selected = await plugin.selectFolder();
      if (!selected?.cancelled) candidate = connection(selected.connection, selected.folder);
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
