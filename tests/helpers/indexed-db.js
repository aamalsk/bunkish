// A request/transaction boundary double; mutations become visible only on commit.
export function indexedDBDouble() {
  let documents = new Map();
  let fail = false;
  const database = {
    createObjectStore() {},
    transaction(name, mode) {
      const working = new Map(documents);
      let pending = 0;
      let aborted = false;
      let completed = false;
      const tx = {
        error: null,
        abort() { if (aborted || completed) return; aborted = true; setImmediate(() => tx.onabort?.()); },
        objectStore() {
          return {
            get(key) { return request(() => working.get(key)); },
            clear() { request(() => { working.clear(); }); },
            put(value, key) { request(() => { if (fail) { fail = false; throw new Error('Quota exceeded'); } working.set(key, value); }); },
            openCursor() {
              const rows = [...working];
              let index = 0;
              const cursorRequest = {};
              function advance() {
                pending++;
                setImmediate(() => {
                  if (aborted) return;
                  cursorRequest.result = index < rows.length ? { key: rows[index][0], value: rows[index][1], continue() { index++; advance(); } } : null;
                  cursorRequest.onsuccess?.();
                  pending--;
                  finish();
                });
              }
              advance();
              return cursorRequest;
            },
          };
        },
      };
      function finish() {
        setImmediate(() => {
          if (pending || aborted || completed) return;
          completed = true;
          if (mode === 'readwrite') documents = working;
          tx.oncomplete?.();
        });
      }
      function request(operation) {
        const result = {};
        pending++;
        setImmediate(() => {
          if (aborted) return;
          try { result.result = operation(); result.onsuccess?.(); }
          catch (error) { tx.error = error; tx.abort(); }
          pending--;
          finish();
        });
        return result;
      }
      return tx;
    },
  };
  return {
    failNextWrite() { fail = true; },
    open() { const request = {}; setImmediate(() => { request.result = database; request.onupgradeneeded?.(); request.onsuccess?.(); }); return request; },
  };
}
