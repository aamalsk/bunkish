import { Capacitor } from '@capacitor/core';
import { newId } from '../timetable/model.js';
import { createPortableFiles, parsePortableFiles } from './portable-storage.js';
import { validateName, validateDatabase } from './validation.js';
import { createAndroidStorage } from './android-storage.js';
import { createWebStorage } from './web-storage.js';

const semester = name => ({ id: newId(), name: validateName(name), timetable: null, attendance: null, draft: null, subjectSettings: {} });
export function createSemesterStorage({ platform = Capacitor.getPlatform(), backend = platform === 'android' ? createAndroidStorage() : createWebStorage() } = {}) {
  let data = null;
  let files = null;
  let epoch = 0;
  let pending = 0;
  let queue = Promise.resolve();
  let warning = '';
  let preview = false;
  let uncertain = false;
  let writeBlocked = false;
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
  async function commit(candidate, { allowSelected = false } = {}) {
    requireStorage({ allowSelected });
    validateDatabase(candidate);
    if (!writeBlocked && data && JSON.stringify(candidate) === JSON.stringify(data)) return;
    candidate.revision = newId();
    const valid = data !== null && !preview && !writeBlocked;
    const next = await createPortableFiles(candidate, valid ? files : {});
    const result = await backend.commit(next, { originalValid: valid || !Object.keys(files || {}).length });
    files = next;
    data = candidate;
    preview = false;
    writeBlocked = false;
    warning = result?.warning || '';
  }
  async function load({ existingOnly = false, staged = false } = {}) {
    const previous = preview ? { data, epoch } : null;
    if (!staged) { data = null; preview = false; epoch++; files = null; }
    let loadedFiles;
    try {
      loadedFiles = await backend.load();
      let loadedData;
      let loadedWarning = '';
      if (!Object.keys(loadedFiles).length) {
        if (existingOnly) throw new Error('Select an existing Bunkish data folder containing manifest.json.');
        const first = semester('Semester 1');
        loadedData = { datasetId: newId(), revision: newId(), activeId: first.id, settings: {}, semesters: [first] };
        loadedFiles = await createPortableFiles(loadedData);
        loadedWarning = (await backend.commit(loadedFiles))?.warning || '';
      } else loadedData = await parsePortableFiles(loadedFiles);
      await backend.accept?.(loadedFiles);
      // Publish the new dataset and invalidate old adapters only after the
      // native folder reference is durable. Reads during staging still see A.
      files = loadedFiles; data = loadedData; preview = false; warning = loadedWarning;
      uncertain = false; writeBlocked = false;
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
    native: platform === 'android',
    get connectionVersion() { return epoch; },
    get connectionIdentity() { return backend.identity ?? null; },
    get connectionUncertain() { return uncertain || Boolean(backend.uncertain); },
    get connectionUnavailable() { return writeBlocked; },
    get configured() { return data !== null && !preview && !uncertain && !backend.uncertain && !writeBlocked; },
    prepare: ({ allowUnconfigured = false } = {}) => enqueue(async () => {
      requireConfirmed();
      // Only a missing folder reference permits preview. Revoked access and damaged
      // datasets must still go through recovery, never an empty replacement.
      if (allowUnconfigured && platform === 'android' && await backend.isConfigured?.() === false) {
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
        if (!backend.select) throw new Error('Folder selection is available in the Android app.');
        const previous = { data, files, epoch, preview, warning };
        try {
          // The queue has settled all earlier writes, including failed writes.
          // Opening an independent tree never needs to read or repair the old one.
          const selected = await backend.select();
          if (selected?.cancelled) return false;
          await load({ existingOnly, staged: true });
          return true;
        } catch (error) {
          data = previous.data; files = previous.files; epoch = previous.epoch;
          preview = previous.preview; warning = previous.warning;
          if (error.code === 'CONNECTION_UNCERTAIN' || backend.uncertain) { uncertain = true; epoch++; }
          if (error.code === 'ACTIVE_FOLDER_UNAVAILABLE') writeBlocked = true;
          try { await backend.reject?.(); }
          catch { warning = 'The selected folder could not be released. Reopen the app before selecting another folder.'; }
          throw error;
        }
      });
    },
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
      return {
        timetable: {
          native: platform === 'android',
          async read() { return { connected: !preview, data: current().timetable }; },
          async save(value) { const copy = structuredClone(value); return mutate(candidate => { const item = find(candidate, id); item.timetable = copy; item.draft = null; }, version); },
          clear: () => set('timetable', null),
          readDraft: () => current().draft,
          writeDraft: value => set('draft', value),
          clearDraft: () => set('draft', null),
        },
        attendance: {
          async read() { return { connected: !preview, data: current().attendance }; },
          save: value => set('attendance', value), clear: () => set('attendance', null),
        },
        readSubjectSettings: () => current().subjectSettings,
        saveSubjectSettings: value => set('subjectSettings', value),
      };
    },
    async create(name) { const item = semester(name); return mutate(candidate => { candidate.semesters.push(item); return item.id; }); },
    rename: (id, name) => mutate(candidate => { find(candidate, id).name = validateName(name); }),
    activate: id => mutate(candidate => { find(candidate, id); candidate.activeId = id; }),
    remove: id => mutate(candidate => {
      find(candidate, id);
      candidate.semesters = candidate.semesters.filter(item => item.id !== id);
      if (!candidate.semesters.length) candidate.semesters.push(semester('Semester 1'));
      if (candidate.activeId === id) candidate.activeId = candidate.semesters[0].id;
    }),
    saveSettings(value) { const copy = structuredClone(value); return mutate(candidate => { candidate.settings = copy; }); },
    exportPortableFiles() {
      const version = epoch;
      return enqueue(async () => {
        if (version !== epoch) throw new Error('The dataset changed. Select the operation again.');
        requireStorage();
        const snapshot = await backend.snapshot();
        await parsePortableFiles(snapshot);
        return snapshot;
      });
    },
    createBackup() {
      const version = epoch;
      return enqueue(async () => {
        if (version !== epoch) throw new Error('The dataset changed. Select the operation again.');
        requireStorage();
        if (!backend.backup) throw new Error('ZIP backup creation is available in the Android app.');
        const snapshot = await backend.snapshot();
        await parsePortableFiles(snapshot);
        return backend.backup(snapshot);
      });
    },
    createRecoveryBackup(snapshot) {
      const copy = structuredClone(snapshot);
      const version = epoch;
      return enqueue(async () => {
        requireConfirmed();
        if (version !== epoch) throw new Error('The data folder changed. Select the backup again.');
        if (!backend.backup) throw new Error('Recovery backup creation is available in the Android app.');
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
