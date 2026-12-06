// Browser-only authority. Android never constructs this backend.
export function createWebStorage(indexedDB = globalThis.indexedDB) {
  let database;
  async function open() {
    if (!database) database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('bunkish-files', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('documents');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return database;
  }
  async function transaction(mode, run) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('documents', mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || new Error('Browser storage transaction failed.'));
      tx.onerror = () => {};
      run(tx.objectStore('documents'), value => { result = value; }, tx);
    });
  }
  let expected;
  const load = (refresh = true) => transaction('readonly', (store, done) => {
    const files = {};
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) { files[cursor.key] = cursor.value; cursor.continue(); }
      else { if (refresh) expected = files['manifest.json'] ?? null; done(files); }
    };
  });
  return {
    load, async snapshot() { const files = await load(false); if ((files['manifest.json'] ?? null) !== expected) throw new Error('Browser data changed in another tab. Reload before continuing.'); return files; },
    async commit(files) {
      const result = await transaction('readwrite', (store, done, tx) => {
        const request = store.get('manifest.json');
        request.onsuccess = () => {
          if ((request.result ?? null) !== expected) { tx.abort(); return; }
          store.clear();
          for (const [path, text] of Object.entries(files)) store.put(text, path);
          done({});
        };
      });
      expected = files['manifest.json'];
      return result;
    },
  };
}
