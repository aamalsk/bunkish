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
  function requireStorage({ allowSelected = false } = {}) {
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
    if (!data) throw new Error('Connect a valid storage folder before editing.');
    return structuredClone(data);
  }
  async function commit(candidate, { allowSelected = false } = {}) {
    requireStorage({ allowSelected });
    validateDatabase(candidate);
    if (data && JSON.stringify(candidate) === JSON.stringify(data)) return;
    candidate.revision = newId();
    const valid = data !== null && !preview;
    const next = await createPortableFiles(candidate, valid ? files : {});
    const result = await backend.commit(next, { originalValid: valid || !Object.keys(files || {}).length });
    files = next;
    data = candidate;
    preview = false;
    warning = result?.warning || '';
  }
  async function load() {
    const previous = preview ? { data, epoch } : null;
    data = null;
    preview = false;
    epoch++;
    files = null;
    try {
      files = await backend.load();
      if (!Object.keys(files).length) {
        const first = semester('Semester 1');
        await commit({ datasetId: newId(), revision: newId(), activeId: first.id, settings: {}, semesters: [first] });
      } else data = await parsePortableFiles(files);
      await backend.accept?.();
      return read();
    } catch (error) {
      if (previous) { data = previous.data; epoch = previous.epoch; preview = true; }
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
    get configured() { return data !== null && !preview; },
    prepare: ({ allowUnconfigured = false } = {}) => enqueue(async () => {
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
    async connect() {
      return enqueue(async () => {
        if (!backend.select) throw new Error('Folder selection is available in the Android app.');
        const selected = await backend.select();
        if (selected?.cancelled) return false;
        await load();
        return true;
      });
    },
    async recover() {
      return enqueue(async () => { await backend.recover(); return load(); });
    },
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
      return enqueue(async () => {
        requireStorage();
        const snapshot = await backend.snapshot();
        await parsePortableFiles(snapshot);
        return snapshot;
      });
    },
    createBackup() {
      return enqueue(async () => {
        requireStorage();
        if (!backend.backup) throw new Error('ZIP backup creation is available in the Android app.');
        const snapshot = await backend.snapshot();
        await parsePortableFiles(snapshot);
        return backend.backup(snapshot);
      });
    },
    async prepareRestoreFiles(source) {
      requireStorage({ allowSelected: true });
      const imported = await parsePortableFiles(structuredClone(source));
      const expected = files?.['manifest.json'] ?? null;
      const version = epoch;
      return {
        semesters: imported.semesters.length,
        restore: () => enqueue(async () => {
          if (version !== epoch || (files?.['manifest.json'] ?? null) !== expected) throw new Error('Data changed while confirmation was open. Select the backup again.');
          await commit(structuredClone(imported), { allowSelected: true });
          epoch++;
          try { await backend.accept?.(); } catch (error) { warning = `Data was restored, but folder access could not be retained: ${error.message}`; }
          return read();
        }),
      };
    },
    async restorePortableFiles(source) { return (await this.prepareRestoreFiles(source)).restore(); },
  };
}
