import { newId } from '../timetable/model.js';
import { createPortableFiles, parsePortableFiles, validatePortableInventory } from './portable-storage.js';
import { validateName, validateDatabase } from './validation.js';
import { createAndroidStorage } from './android-storage.js';
import { localDateIso, reconcileAttendanceHistory } from '../attendance/model.js';

const semester = name => ({ id: newId(), name: validateName(name), tracking: { startedOn: localDateIso(), endedOn: null }, timetable: null, attendance: null, draft: null, subjectSettings: {} });
export function createSemesterStorage({ backend = createAndroidStorage(), now = () => new Date() } = {}) {
  let data = null;
  let files = null;
  let epoch = 0;
  let pending = 0;
  let queue = Promise.resolve();
  let warning = '';
  let preview = false;
  let uncertain = false;
  let writeBlocked = false;
  let selectionRecovery = null;
  let integrityProblem = '';
  const integrityListeners = new Set();
  function blockIntegrity(error) {
    writeBlocked = true;
    integrityProblem = `Dataset integrity could not be confirmed. ${error.message} Attendance recommendations are paused. Reconnect the folder or use recovery options in Settings.`;
    for (const listener of integrityListeners) listener(integrityProblem, structuredClone(data));
  }
  function requireConfirmed() {
    if (uncertain || backend.uncertain) throw Object.assign(new Error('Confirm a data folder before using dataset data.'), { code: 'CONNECTION_UNCERTAIN' });
  }
  function requireStorage({ allowSelected = false } = {}) {
    requireConfirmed();
    if (writeBlocked && !allowSelected) throw new Error('Reconnect the data folder before saving. Existing changes are still unsaved.');
    if (preview && !(allowSelected && files !== null)) throw new Error('Add a timetable and select a storage folder before saving data.');
  }
  function enqueue(operation) {
    pending++;
    const task = queue.catch(() => {}).then(operation);
    queue = task;
    task.finally(() => { pending--; }).catch(() => {});
    return task;
  }
  function read() {
    requireConfirmed();
    if (writeBlocked) throw new Error('The data folder is unavailable. Reconnect it before viewing dataset data.');
    if (!data) throw new Error('Connect a valid storage folder before editing.');
    return structuredClone(data);
  }
  async function revalidate() {
    requireStorage();
    try {
      const persisted = await backend.snapshot();
      // Models were validated on load. Fresh checksums plus exact byte equality
      // validate that same dataset without reparsing unchanged attendance history.
      await validatePortableInventory(persisted);
      if (Object.keys({ ...files, ...persisted }).some(path => files[path] !== persisted[path])) throw new Error('Storage files changed outside Bunkish.');
      return persisted;
    } catch (error) { blockIntegrity(error); throw error; }
  }
  async function commit(candidate, { allowSelected = false } = {}) {
    requireStorage({ allowSelected });
    validateDatabase(candidate);
    if (!writeBlocked && data && JSON.stringify(candidate) === JSON.stringify(data)) { await revalidate(); return; }
    candidate.revision = newId();
    const valid = data !== null && !preview && !writeBlocked;
    const next = await createPortableFiles(candidate, valid ? files : {});
    let result;
    try { result = await backend.commit(next, { originalValid: valid || !Object.keys(files || {}).length }); }
    catch (error) {
      if (error.integrityFailure || ['DATASET_INTEGRITY', 'RECOVERY_CONFLICT'].includes(error.code)) blockIntegrity(error);
      throw error;
    }
    files = next;
    data = candidate;
    preview = false;
    writeBlocked = false;
    integrityProblem = '';
    warning = result?.warning || '';
  }
  async function load({ existingOnly = false, staged = false, selected = false } = {}) {
    const previous = preview ? { data, epoch } : null;
    if (!staged) { data = null; preview = false; epoch++; files = null; }
    let loadedFiles;
    try {
      loadedFiles = await backend.load({ selected });
      let loadedData;
      let loadedWarning = '';
      if (!Object.keys(loadedFiles).length) {
        if (existingOnly) throw new Error('Select an existing Bunkish data folder containing manifest.json.');
        const first = semester('Semester 1');
        loadedData = { datasetId: newId(), revision: newId(), activeId: first.id, settings: {}, semesters: [first] };
        loadedFiles = await createPortableFiles(loadedData);
        loadedWarning = (await backend.commit(loadedFiles, { selected }))?.warning || '';
      } else loadedData = await parsePortableFiles(loadedFiles);
      if (selected) await backend.accept?.(loadedFiles);
      // Publish the new dataset and invalidate old adapters only after the
      // native folder reference is durable. Reads during staging still see A.
      files = loadedFiles; data = loadedData; preview = false; warning = loadedWarning;
      uncertain = false; writeBlocked = false;
      integrityProblem = '';
      if (staged) epoch++;
      return read();
    } catch (error) {
      if (!staged) {
        files = loadedFiles ?? null;
        if (previous) { data = previous.data; epoch = previous.epoch; preview = true; }
      }
      throw error;
    }
  }
  function find(candidate, id) {
    const item = candidate.semesters.find(item => item.id === id);
    if (!item) throw new Error('This semester no longer exists.');
    return item;
  }
  function mutate(operation, expectedEpoch = epoch) {
    return enqueue(async () => {
      if (expectedEpoch !== epoch) throw new Error('The dataset was restored or changed. Reload this view before saving.');
      const candidate = read();
      requireStorage();
      const result = operation(candidate);
      await commit(candidate);
      return result;
    });
  }
  return {
    read,
    get connectionVersion() { return epoch; },
    get connectionLocation() { return backend.location ?? null; },
    get connectionIdentity() { return backend.identity ?? null; },
    get connectionUncertain() { return uncertain || Boolean(backend.uncertain); },
    get connectionUnavailable() { return writeBlocked; },
    get integrityProblem() { return integrityProblem; },
    onIntegrityFailure(listener) { integrityListeners.add(listener); return () => integrityListeners.delete(listener); },
    get selectionRecovery() { return selectionRecovery && { ...selectionRecovery }; },
    get configured() { return data !== null && !preview && !uncertain && !backend.uncertain && !writeBlocked; },
    prepare: ({ allowUnconfigured = false } = {}) => enqueue(async () => {
      requireConfirmed();
      // Only a missing folder reference permits preview. Revoked access and damaged
      // datasets must still go through recovery, never an empty replacement.
      if (allowUnconfigured && await backend.isConfigured?.() === false) {
        const first = semester('Semester 1');
        epoch++;
        preview = true;
        files = null;
        data = { datasetId: newId(), revision: newId(), activeId: first.id, settings: {}, semesters: [first] };
        return read();
      }
      return load();
    }),
    async connect({ existingOnly = false } = {}) {
      return enqueue(async () => {
        const previous = { data, files, epoch, preview, warning };
        let selected = false;
        try {
          // The queue has settled all earlier writes, including failed writes.
          // Opening an independent tree never needs to read or repair the old one.
          if (selectionRecovery) { await backend.reject?.(); selectionRecovery = null; }
          const result = await backend.select();
          if (result?.cancelled) return false;
          selected = true;
          await load({ existingOnly, staged: true, selected: true });
          return true;
        } catch (error) {
          data = previous.data; files = previous.files; epoch = previous.epoch;
          preview = previous.preview; warning = previous.warning;
          if (error.code === 'CONNECTION_UNCERTAIN' || backend.uncertain) { uncertain = true; epoch++; }
          if (error.code === 'ACTIVE_FOLDER_UNAVAILABLE') writeBlocked = true;
          if (selected && error.code === 'RECOVERY_REQUIRED') {
            selectionRecovery = { folder: backend.selectedIdentity ?? null, existingOnly };
            throw error;
          }
          try { await backend.reject?.(); }
          catch { warning = 'The selected folder could not be released. Reopen the app before selecting another folder.'; }
          throw error;
        }
      });
    },
    recoverSelection: () => enqueue(async () => {
      if (!selectionRecovery) throw new Error('No selected folder is awaiting recovery.');
      const { existingOnly } = selectionRecovery;
      try {
        await backend.recover({ selected: true, validate: async recovered => {
          if (Object.keys(recovered).length) await parsePortableFiles(recovered);
          else if (existingOnly) throw new Error('Select an existing Bunkish data folder containing manifest.json.');
        } });
        await load({ existingOnly, staged: true, selected: true });
        selectionRecovery = null;
        return true;
      } catch (error) {
        if (error.code === 'CONNECTION_UNCERTAIN' || backend.uncertain) { uncertain = true; epoch++; }
        throw error;
      }
    }),
    cancelSelectionRecovery: () => enqueue(async () => {
      if (!selectionRecovery) return;
      await backend.reject?.();
      selectionRecovery = null;
    }),
    async recover() {
      return enqueue(async () => {
        requireConfirmed();
        try { await backend.recover(); return await load({ staged: true }); }
        catch (error) { writeBlocked = true; throw error; }
      });
    },
    reload: () => enqueue(async () => {
      requireConfirmed();
      try { return await load({ staged: true }); }
      catch (error) { writeBlocked = true; throw error; }
    }),
    revalidate: () => enqueue(revalidate),
    isBusy: () => pending > 0,
    get warning() { return warning; },
    stores(id) {
      find(read(), id);
      const version = epoch;
      function current() {
        if (version !== epoch) throw new Error('The dataset was restored or changed. Reload this view before saving.');
        return find(read(), id);
      }
      const set = (key, value) => {
        const copy = structuredClone(value);
        return mutate(candidate => { find(candidate, id)[key] = copy; }, version);
      };
      const saveTimetable = (value, clearDraft = false) => {
        const copy = structuredClone(value);
        return mutate(candidate => {
          const item = find(candidate, id);
          item.attendance = reconcileAttendanceHistory(item.timetable, copy, item.attendance, now(), item.tracking);
          item.timetable = copy;
          if (clearDraft) item.draft = null;
          return { attendance: structuredClone(item.attendance), tracking: structuredClone(item.tracking) };
        }, version);
      };
      return {
        timetable: {
          async read() { return { connected: !preview, data: current().timetable }; },
          save: value => saveTimetable(value, true),
          clear: () => saveTimetable(null),
          readDraft: () => current().draft,
          writeDraft: value => set('draft', value),
          clearDraft: () => set('draft', null),
        },
        attendance: {
          async read() { const item = current(); return { connected: !preview, data: item.attendance, tracking: item.tracking }; },
          save: value => set('attendance', value), clear: () => set('attendance', null),
        },
        readSubjectSettings: () => current().subjectSettings,
        saveSubjectSettings: value => set('subjectSettings', value),
      };
    },
    async create(name) { const item = semester(name); return mutate(candidate => { candidate.semesters.push(item); return item.id; }); },
    rename: (id, name) => mutate(candidate => { find(candidate, id).name = validateName(name); }),
    setTracking(id, value) { const copy = structuredClone(value); return mutate(candidate => { find(candidate, id).tracking = copy; }); },
    end: (id, endedOn = localDateIso()) => mutate(candidate => { find(candidate, id).tracking.endedOn = endedOn; }),
    reopen: id => mutate(candidate => { find(candidate, id).tracking.endedOn = null; }),
    activate: id => mutate(candidate => { find(candidate, id); candidate.activeId = id; }),
    remove: id => mutate(candidate => {
      find(candidate, id);
      candidate.semesters = candidate.semesters.filter(item => item.id !== id);
      if (!candidate.semesters.length) candidate.semesters.push(semester('Semester 1'));
      if (candidate.activeId === id) candidate.activeId = candidate.semesters[0].id;
    }),
    saveSettings(value) { const copy = structuredClone(value); return mutate(candidate => { candidate.settings = copy; }); },
    patchSettings(value) { const copy = structuredClone(value); return mutate(candidate => { Object.assign(candidate.settings, copy); }); },
    exportPortableFiles() {
      const version = epoch;
      return enqueue(async () => {
        if (version !== epoch) throw new Error('The dataset changed. Select the operation again.');
        return revalidate();
      });
    },
    createBackup() {
      const version = epoch;
      return enqueue(async () => {
        if (version !== epoch) throw new Error('The dataset changed. Select the operation again.');
        const snapshot = await revalidate();
        return backend.backup(snapshot);
      });
    },
    createRecoveryBackup(snapshot) {
      const copy = structuredClone(snapshot);
      const version = epoch;
      return enqueue(async () => {
        requireConfirmed();
        if (version !== epoch) throw new Error('The data folder changed. Select the backup again.');
        copy.revision = newId();
        return backend.backup(await createPortableFiles(copy));
      });
    },
    async prepareRestoreFiles(source) {
      requireStorage({ allowSelected: true });
      const expected = files?.['manifest.json'] ?? null;
      const version = epoch;
      const imported = await parsePortableFiles(structuredClone(source));
      return {
        semesters: imported.semesters.length,
        restore: ({ confirmed = false } = {}) => enqueue(async () => {
          if (!confirmed) throw new Error('Confirm replacement before restoring data.');
          if (version !== epoch || (files?.['manifest.json'] ?? null) !== expected) throw new Error('Data changed while confirmation was open. Select the backup again.');
          const before = await backend.snapshot();
          if (Object.keys(before).length) {
            if (!backend.backup) throw new Error('A verified pre-restore backup is required before replacing data.');
            const backup = await backend.backup(before);
            if (backup?.cancelled) throw new Error('Restore cancelled. Existing data was not changed.');
            if (backup?.verified !== true) throw new Error('The pre-restore backup could not be verified. Existing data was not changed.');
            const after = await backend.snapshot();
            if (Object.keys({ ...before, ...after }).some(path => before[path] !== after[path])) throw new Error('Data changed while backing up. Select the restore again.');
          }
          await commit(structuredClone(imported), { allowSelected: true });
          epoch++;
          return read();
        }),
      };
    },
    async restorePortableFiles(source, options) { return (await this.prepareRestoreFiles(source)).restore(options); },
  };
}
