import { createPortableStorage } from './portable-folder.js';
import { createSnapshot, readSnapshots } from './portable-snapshots.js';

export function createPortableManager(semesters, folder = createPortableStorage()) {
  let queue = Promise.resolve();
  let connected = false;
  let writable = false;
  let location = null;
  let generation = '';
  let error = '';
  let warning = '';
  function checkpoint(mode = 'write') {
    semesters.setPortableState({ mode, location, generation, datasetId: semesters.read().datasetId });
  }
  const listeners = new Set();
  const state = () => ({ connected, location, writable, error, warning });
  function publish() {
    for (const listener of listeners) {
      try { listener(state()); } catch (problem) { console.error(problem); }
    }
  }
  function serial(operation) {
    const task = queue.then(async () => {
      try {
        const result = await operation();
        if (result !== false) error = '';
        publish();
        return result;
      } catch (problem) {
        error = problem.message || 'Portable backup failed.';
        publish();
        throw problem;
      }
    });
    // Keep the queue usable, but expose failures through status and the returned promise.
    queue = task.catch(() => {});
    return task;
  }
  async function inspect(result, allowEmpty = false) {
    connected = Boolean(result.connected);
    location = result.location;
    writable = false;
    generation = '';
    warning = '';
    if (!connected) return null;
    const selected = await readSnapshots(result.files);
    generation = selected.generation || '';
    if (selected.damaged.length) warning = 'A damaged snapshot was skipped. An older verified backup is available.';
    if (result.errors?.length) warning = 'Some backup files could not be read. Existing generations were preserved.';
    const saved = semesters.portableState();
    const sameFolder = saved?.location === location && saved.datasetId === semesters.read().datasetId && saved.mode === 'write';
    const sameGeneration = (saved?.generation || '') === generation;
    const sameRevision = selected.data?.revision === semesters.read().revision;
    writable = allowEmpty && !selected.data;
    if (!allowEmpty && sameFolder && (sameGeneration || sameRevision)
      && (!selected.data || selected.data.datasetId === semesters.read().datasetId)) writable = true;
    if (selected.data && !writable) warning = 'This folder contains existing or externally changed data. Restore it before automatic backups can begin.';
    return selected;
  }
  async function sync() {
    if (!connected || !writable) return false;
    const remote = await readSnapshots((await folder.read()).files);
    if ((remote.generation || '') !== generation) {
      writable = false;
      throw new Error('The portable folder changed outside this session. Restore it before writing another snapshot.');
    }
    if (remote.data?.revision === semesters.read().revision) { checkpoint(); return true; }
    const files = await semesters.exportPortableFiles();
    const snapshot = await createSnapshot(files, generation);
    // The adapter verifies each new file; an interrupted write cannot modify older generations.
    await folder.write(snapshot.files);
    const verified = await readSnapshots((await folder.read()).files);
    if (verified.generation !== snapshot.generation) throw new Error('The new portable snapshot could not be verified. Previous generations were preserved.');
    generation = snapshot.generation;
    checkpoint();
  }
  return {
    status: state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    select() {
      return serial(async () => {
        writable = false;
        const selected = await inspect(await folder.select(), true);
        // Selection of any existing data is read-only, including a backup from this device.
        if (selected?.data) { writable = false; checkpoint('read'); }
        else { checkpoint(); await sync(); }
        if (selected?.data) warning = 'Existing backup preserved. Use Restore from folder to resume automatic backups.';
        return { ...state(), restored: false };
      });
    },
    restore() {
      return serial(async () => {
        const result = await folder.read();
        if (!result.connected) throw new Error('Select a storage folder first.');
        const selected = await readSnapshots(result.files);
        if (!selected.data) throw new Error('No complete backup is available in this folder.');
        // No remote writes are part of restoration. Local replacement is the sole commit point.
        const imported = await semesters.restorePortableFiles(selected.files);
        connected = true;
        location = result.location;
        generation = selected.generation || '';
        writable = true;
        warning = selected.damaged.length ? 'Restored the last verified snapshot; a damaged generation was skipped.' : '';
        try { checkpoint(); }
        catch {
          writable = false;
          warning = 'Data was restored locally, but automatic backup could not be enabled. Reconnect the folder when device storage is available.';
        }
        return { activeId: imported.activeId, location };
      });
    },
    refresh() {
      return serial(async () => {
        await inspect(await folder.read());
        await sync();
        return state();
      });
    },
    scheduleSync() { void serial(sync).catch(() => {}); },
    whenIdle() { return queue; },
    exportNow() { return serial(sync); },
  };
}
