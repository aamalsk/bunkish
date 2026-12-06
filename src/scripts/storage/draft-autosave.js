// Coalesce workflow changes, but retain a failed candidate until retry/discard.
export function createDraftAutosave(save, onState = () => {}, delay = 350) {
  let value;
  let timer;
  let saving = false;
  let queue = Promise.resolve();
  let failure = null;
  let disposed = false;
  function notify() { if (!disposed) onState({ dirty: value !== undefined, saving, error: failure }); }
  function schedule(candidate) {
    if (disposed) return;
    value = structuredClone(candidate);
    failure = null;
    clearTimeout(timer);
    timer = setTimeout(() => { void flush().catch(() => {}); }, delay);
    timer.unref?.();
    notify();
  }
  function flush() {
    clearTimeout(timer);
    const task = queue.catch(() => {}).then(async () => {
      if (disposed || value === undefined) return;
      const candidate = value;
      saving = true;
      notify();
      try {
        await save(candidate);
        if (value === candidate) value = undefined;
        failure = null;
      } catch (error) { failure = error; throw error; }
      finally { saving = false; notify(); }
    });
    queue = task;
    return task;
  }
  async function discard(operation = async () => {}) {
    clearTimeout(timer);
    await queue.catch(() => {});
    try { await operation(); }
    catch (error) { failure = error; notify(); throw error; }
    value = undefined;
    failure = null;
    notify();
  }
  return { schedule, flush, discard, dispose() { disposed = true; clearTimeout(timer); value = undefined; }, get dirty() { return value !== undefined; }, get saving() { return saving; } };
}
