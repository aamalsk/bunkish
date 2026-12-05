import assert from 'node:assert/strict';
import test from 'node:test';
import { newTimetable, defaultClasses } from '../src/scripts/timetable/model.js';
import { setupTimetable } from '../src/scripts/timetable/controller.js';
import { createTimetableStorage } from '../src/scripts/storage/timetable-storage.js';

// A small DOM boundary double: exercise real controller handlers without a browser.
function element() {
  return {
    events: {}, dataset: {}, hidden: false, innerHTML: '', textContent: '', open: false,
    classList: { toggle() {} },
    addEventListener(name, handler) { this.events[name] = handler; },
    setAttribute() {}, focus() {},
    showModal() { this.open = true; }, close() { this.open = false; },
    querySelectorAll() { return []; },
  };
}
function screen(storage) {
  const content = element();
  const dialog = element();
  const formContent = element();
  const error = element();
  const title = element();
  const close = element();
  const header = element();
  const view = element();
  content.querySelector = () => element();
  dialog.querySelector = selector => ({
    '[data-dialog-content]': formContent, '[data-dialog-error]': error,
    '[data-close-dialog]': close, h2: title,
  })[selector];
  view.querySelector = selector => ({
    '[data-timetable-content]': content, '[data-timetable-dialog]': dialog,
  })[selector];
  const root = {
    querySelector: selector => selector === '#timetable-view' ? view : header,
    defaultView: {
      scrollTo() {},
      FormData: class {
        constructor(form) { this.fields = form.fields; }
        get(name) { return this.fields[name] ?? null; }
        getAll(name) { return this.fields[name] ?? []; }
      },
    },
  };
  const controller = setupTimetable(root, storage);
  controller.onNavigate('timetable');
  return {
    ...controller, content, dialog, error, header,
    async click(action, dataset = {}) {
      const button = { dataset: { action, ...dataset } };
      await content.events.click({ target: { closest: () => button } });
    },
    async modal(action, dataset = {}) {
      const button = { dataset: { modalAction: action, ...dataset } };
      await formContent.events.click({ target: { closest: () => button } });
    },
    submit(form, fields, id = '') {
      formContent.events.submit({ preventDefault() {}, target: { dataset: { form, id }, fields } });
    },
  };
}
function persistentStorage() {
  const cache = new Map();
  let file = null;
  const flags = { denied: false, revoked: false, corruptRead: false, granted: true, pickerRequests: 0 };
  const plugin = {
    read: async () => {
      if (flags.corruptRead) throw new Error('The saved file is damaged.');
      return { connected: flags.granted, needsAccess: !flags.granted, json: flags.granted ? file : null };
    },
    requestDirectory: async () => {
      flags.pickerRequests++;
      if (flags.denied) throw Object.assign(new Error('Folder access was not granted.'), { code: 'ACCESS_DENIED' });
      flags.granted = true;
      return { connected: true, json: file };
    },
    write: async ({ json }) => {
      if (flags.revoked) throw Object.assign(new Error('Access revoked. Reconnect the folder.'), { code: 'ACCESS_REVOKED' });
      file = json;
    },
  };
  const local = {
    getItem: key => { if (flags.corruptRead && key === 'bunkish.timetable.local.v2') throw new Error('The saved file is damaged.'); return cache.get(key) ?? null; },
    setItem: (key, value) => { if (flags.revoked && key === 'bunkish.timetable.local.v2') throw new Error('Storage full. Try again.'); cache.set(key, value); },
    removeItem: key => cache.delete(key),
  };
  return {
    storage: createTimetableStorage({ platform: 'android', plugin, local }),
    flags, getFile: () => { const data = JSON.parse(cache.get('bunkish.timetable.local.v2') || 'null')?.data; return data ? JSON.stringify(data) : null; }, setFile: data => { file = JSON.stringify(data); },
  };
}

test('controller runs subjects → schedule → review → save, then restores saved data', async () => {
  const { storage, getFile } = persistentStorage();
  const app = screen(storage);
  await app.ready;
  assert.ok(app.content.innerHTML.includes('No timetable yet'));
  await app.click('setup');
  assert.ok(app.content.innerHTML.includes('Add Subject'));
  assert.equal(app.header.hidden, false);

  await app.click('add-subject');
  app.submit('subject', { name: 'Economics', icon: 'chart' });
  assert.ok(app.content.innerHTML.includes('Economics'));
  const addedSubjectId = storage.readDraft().data.subjects[0].id;
  await app.click('edit-subject', { id: addedSubjectId });
  app.submit('subject', { name: 'Business Skills', icon: 'calendar-check' }, addedSubjectId);
  assert.ok(app.content.innerHTML.includes('Business Skills'));
  await app.click('subjects-next');
  assert.ok(app.content.innerHTML.includes('Monday'));
  assert.equal(storage.readDraft().data.days.Monday.length, 0);
  await app.click('add-class');
  app.submit('class', { subjectId: addedSubjectId, start: '09:00', end: '10:00' });
  const first = storage.readDraft().data.days.Monday[0];
  await app.click('add-class');
  app.submit('class', { subjectId: addedSubjectId, start: '09:30', end: '10:30' });
  assert.equal(app.error.hidden, false);
  assert.ok(app.error.textContent.includes('overlaps'));
  assert.equal(storage.readDraft().data.days.Monday[0].start, '09:00');
  await app.click('edit-class', { id: first.id });
  app.submit('class', { subjectId: first.subjectId, start: '08:00', end: '09:00' }, first.id);
  assert.equal(app.dialog.open, false);
  assert.equal(storage.readDraft().data.days.Monday[0].start, '08:00');
  await app.click('copy-day');
  app.submit('copy', { days: ['Tuesday'] });
  assert.equal(storage.readDraft().data.days.Tuesday[0].start, '08:00');
  await app.click('day', { day: 'Saturday' });
  await app.click('next-day');
  assert.ok(app.content.innerHTML.includes('Check your timetable and save.'));
  await app.click('save');
  assert.ok(app.content.innerHTML.includes('Saved on this device.'));
  assert.ok(getFile().includes('Business Skills'));
  assert.equal(storage.readDraft(), null);

  const restarted = screen(storage);
  await restarted.ready;
  assert.ok(restarted.content.innerHTML.includes('Your weekly class schedule.'));
  assert.ok(restarted.content.innerHTML.includes('Edit Timetable'));
  assert.equal(restarted.header.hidden, false);
  await restarted.click('review-day', { day: 'Tuesday' });
  assert.ok(restarted.content.innerHTML.includes('8:00'));
  assert.equal(restarted.header.hidden, false);
});

test('controller preserves data and offers retry after picker denial or a failed local save', async () => {
  const { storage, flags, getFile } = persistentStorage();
  flags.granted = false;
  flags.denied = true;
  const app = screen(storage);
  await app.ready;
  await app.click('setup');
  assert.ok(app.content.innerHTML.includes('Storage location'));
  assert.equal(flags.pickerRequests, 0);
  assert.equal(storage.readDraft(), null);
  await app.click('select-storage');
  assert.ok(app.content.innerHTML.includes('Folder access was not granted.'));
  assert.ok(app.content.innerHTML.includes('Select storage location'));
  flags.denied = false;
  await app.click('select-storage');
  await app.click('add-subject');
  app.submit('subject', { name: 'Economics', icon: 'chart' });
  const subjectId = storage.readDraft().data.subjects[0].id;
  await app.click('subjects-next');
  await app.click('add-class');
  app.submit('class', { subjectId, start: '09:00', end: '10:00' });
  await app.click('day', { day: 'Saturday' });
  await app.click('next-day');
  flags.revoked = true;
  await app.click('save');
  assert.equal(getFile(), null);
  assert.ok(app.content.innerHTML.includes('Storage full.'));
  assert.ok(app.content.innerHTML.includes('Save Timetable'));
  assert.ok(storage.readDraft());
  flags.revoked = false;
  await app.click('save');
  assert.ok(getFile());
  assert.equal(storage.readDraft(), null);
});

test('a native read error still restores the unfinished draft and permits tab switching', async () => {
  const { storage, flags } = persistentStorage();
  const app = screen(storage);
  await app.ready;
  await app.click('setup');
  await app.click('add-subject');
  app.submit('subject', { name: 'Economics', icon: 'chart' });
  const subjectId = storage.readDraft().data.subjects[0].id;
  await app.click('subjects-next');
  await app.click('add-class');
  app.submit('class', { subjectId, start: '09:00', end: '10:00' });
  flags.corruptRead = true;
  const restarted = screen(storage);
  await restarted.ready;
  assert.ok(restarted.content.innerHTML.includes('Your unfinished draft has been restored.'));
  assert.ok(restarted.content.innerHTML.includes('Could not load the saved timetable.'));
  assert.ok(restarted.content.innerHTML.includes('Copy to…'));
  restarted.onNavigate('attendance');
  assert.equal(restarted.header.hidden, false);
  restarted.onNavigate('timetable');
  assert.equal(restarted.header.hidden, false);
});


test('storage setup can go back without opening the picker or creating a draft', async () => {
  const { storage, flags } = persistentStorage();
  flags.granted = false;
  const app = screen(storage);
  await app.ready;
  await app.startSetup();
  assert.ok(app.content.innerHTML.includes('Bunkish prefers the Documents folder.'));
  assert.ok(app.content.innerHTML.includes('Cloud sync is not available yet.'));
  assert.equal(app.header.hidden, false);
  await app.click('storage-back');
  assert.ok(app.content.innerHTML.includes('No timetable yet'));
  assert.equal(app.header.hidden, false);
  assert.equal(flags.pickerRequests, 0);
  assert.equal(storage.readDraft(), null);
});

test('selecting a folder restores its existing timetable instead of starting a new one', async () => {
  const { storage, flags, setFile } = persistentStorage();
  const saved = newTimetable();
  saved.subjects = [{ id: 'economics', name: 'Economics', icon: 'chart' }];
  saved.days.Monday = defaultClasses(saved.subjects);
  saved.savedAt = '2026-12-04T10:00:00.000Z';
  setFile(saved);
  flags.granted = false;
  const app = screen(storage);
  await app.ready;
  await app.click('setup');
  await app.click('select-storage');
  assert.deepEqual(app.getSaved(), saved);
  assert.ok(app.content.innerHTML.includes('restored from the selected folder'));
  assert.equal(storage.readDraft(), null);
  assert.equal(flags.pickerRequests, 1);
});

test('browser setup continues to use browser storage without a folder picker', async () => {
  const storage = createTimetableStorage({ platform: 'web', local: {
    getItem: () => null, setItem() {}, removeItem() {},
  } });
  const app = screen(storage);
  await app.ready;
  await app.startSetup();
  assert.ok(app.content.innerHTML.includes('Add Subject'));
  assert.ok(!app.content.innerHTML.includes('Select storage location'));
});
