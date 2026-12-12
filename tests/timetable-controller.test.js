import { memoryBackend, memoryTimetable, timetable } from './helpers/storage.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { newTimetable, defaultClasses } from '../src/scripts/timetable/model.js';
import { setupTimetable } from '../src/scripts/timetable/controller.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { captureAttendanceHistory } from '../src/scripts/attendance/model.js';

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
function screen(storage, options) {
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
  const controller = setupTimetable(root, storage, options);
  controller.onNavigate('timetable');
  return {
    ...controller, content, dialog, error, header, formContent,
    async click(action, dataset = {}) {
      const button = { dataset: { action, ...dataset } };
      await content.events.click({ target: { closest: () => button } });
    },
    async modal(action, dataset = {}) {
      const button = { dataset: { modalAction: action, ...dataset } };
      await formContent.events.click({ target: { closest: () => button } });
    },
    async submit(form, fields, id = '') {
      formContent.events.submit({ preventDefault() {}, target: { dataset: { form, id }, fields } });
      await controller.flushDraft();
    },
  };
}
function persistentStorage() {
  const storage = memoryTimetable();
  let file = null;
  const save = storage.save;
  storage.save = async value => { await save(value); file = JSON.stringify(value); };
  return { storage, getFile: () => file };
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
  await app.submit('subject', { name: 'Economics', icon: 'chart' });
  assert.ok(app.content.innerHTML.includes('Economics'));
  const addedSubjectId = storage.readDraft().data.subjects[0].id;
  await app.click('edit-subject', { id: addedSubjectId });
  await app.submit('subject', { name: 'Business Skills', icon: 'calendar-check' }, addedSubjectId);
  assert.ok(app.content.innerHTML.includes('Business Skills'));
  await app.click('subjects-next');
  await app.flushDraft();
  assert.ok(app.content.innerHTML.includes('Monday'));
  assert.equal(storage.readDraft().data.days.Monday.length, 0);
  await app.click('add-class');
  await app.submit('class', { subjectId: addedSubjectId, start: '09:00', end: '10:00' });
  const first = storage.readDraft().data.days.Monday[0];
  await app.click('add-class');
  await app.submit('class', { subjectId: addedSubjectId, start: '09:30', end: '10:30' });
  assert.equal(app.error.hidden, false);
  assert.ok(app.error.textContent.includes('overlaps'));
  assert.equal(storage.readDraft().data.days.Monday[0].start, '09:00');
  await app.click('edit-class', { id: first.id });
  await app.submit('class', { subjectId: first.subjectId, start: '08:00', end: '09:00' }, first.id);
  assert.equal(app.dialog.open, false);
  assert.equal(storage.readDraft().data.days.Monday[0].start, '08:00');
  await app.click('copy-day');
  await app.submit('copy', { days: ['Tuesday'] });
  assert.equal(storage.readDraft().data.days.Tuesday[0].start, '08:00');
  await app.click('day', { day: 'Saturday' });
  await app.click('next-day');
  assert.ok(app.content.innerHTML.includes('Check your timetable and save.'));
  await app.click('save');
  assert.ok(app.content.innerHTML.includes('Saved timetable to your selected folder.'));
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

test('failed saves retain the editor and report unsaved changes', async () => {
  const storage = memoryTimetable();
  const data = newTimetable();
  data.subjects = [{ id: 's', name: 'Economics', icon: 'chart' }];
  data.days.Monday = defaultClasses(data.subjects);
  await storage.writeDraft({ data, stage: 'review', day: 'Monday', initializedSchedule: true, baseSavedAt: null });
  storage.save = async () => { throw new Error('Storage full'); };
  const app = screen(storage);
  await app.ready;
  await app.click('save');
  assert.match(app.content.innerHTML, /Storage full/);
  assert.ok(storage.readDraft());
  assert.equal((await storage.read()).data, null);
});

test('failed draft discard blocks submissions and retains the draft for editing and retry', async t => {
  const storage = memoryTimetable();
  const saved = timetable();
  await storage.save(saved);
  const app = screen(storage);
  t.after(() => app.destroy());
  await app.ready;
  await app.click('edit-timetable');
  await app.flushDraft();
  await app.click('day', { day: 'Tuesday' });
  const pendingDraft = app.unsavedDraft();
  let reject;
  storage.clearDraft = () => new Promise((_, fail) => { reject = fail; });
  const discarding = app.modal('discard');
  await new Promise(resolve => setImmediate(resolve));
  // A queued submit must also be rejected, even if it bypasses disabled buttons.
  app.formContent.events.submit({ preventDefault() {}, target: {
    dataset: { form: 'subject', id: '' }, fields: { name: 'Edit during discard', icon: 'code' },
  } });
  assert.deepEqual(app.unsavedDraft(), pendingDraft);
  assert.equal(app.isBusy(), true);
  reject(new Error('Discard refused'));
  await discarding;
  assert.match(app.content.innerHTML, /Discard refused/);
  assert.deepEqual(app.unsavedDraft(), pendingDraft);
  assert.deepEqual((await storage.read()).data, saved);
  await app.modal('subjects');
  await app.submit('subject', { name: 'Accepted after failure', icon: 'code' });
  assert.ok(storage.readDraft().data.subjects.some(subject => subject.name === 'Accepted after failure'));
  storage.clearDraft = async () => storage.writeDraft(null);
  await app.modal('discard');
  assert.equal(storage.readDraft(), null);
  assert.equal(app.unsavedDraft(), null);
  assert.equal(app.isBusy(), false);
});

test('saving a class removal hands the committed attendance snapshot to the UI', async () => {
  const morning = new Date(2026, 11, 7, 8);
  const semesters = createSemesterStorage({ backend: memoryBackend(), now: () => morning });
  await semesters.prepare();
  const id = semesters.read().activeId;
  const tracking = { startedOn: '2026-12-07', endedOn: null };
  await semesters.setTracking(id, tracking);
  const scoped = semesters.stores(id);
  const previous = timetable();
  const removed = previous.days.Monday[0].id;
  previous.days.Monday.push({ id: 'kept', subjectId: 'subject-1', start: '11:00', end: '12:00' });
  await scoped.timetable.save(previous);
  await scoped.attendance.save(captureAttendanceHistory(previous, null, morning, tracking));
  let committed;
  const app = screen(scoped.timetable, { onChange: (saved, result) => { committed = result; } });
  await app.ready;
  await app.click('edit-timetable');
  await app.modal('delete-class', { id: removed });
  await app.modal('review');
  await app.click('save');
  assert.deepEqual(committed, { attendance: (await scoped.attendance.read()).data, tracking });
  assert.deepEqual(committed.attendance.historyPending['2026-12-07'].map(item => item.entry.id), ['kept']);
  assert.equal(scoped.timetable.readDraft(), null);
  app.destroy();
});

test('both timetable entry points wait for storage and cancellation creates no draft', async () => {
  for (const entry of ['button', 'attendance']) {
    const storage = memoryTimetable();
    let finish;
    let requests = 0;
    const app = screen(storage, { onBeforeSetup: () => { requests++; return new Promise(resolve => { finish = resolve; }); } });
    await app.ready;
    const pending = entry === 'button' ? app.click('setup') : app.startSetup();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1);
    assert.equal(storage.readDraft(), null);
    assert.match(app.content.innerHTML, /No timetable yet/);
    await app.click('setup');
    assert.equal(requests, 1);
    finish(false);
    await pending;
    await app.flushDraft();
    assert.equal(storage.readDraft(), null);
    assert.equal(app.isBusy(), false);
  }
});

test('folder handoff starts setup with fresh adapters and saves drafts only to the selected dataset', async () => {
  const backend = memoryBackend();
  backend.isConfigured = async () => false;
  backend.select = async () => ({});
  const semesters = createSemesterStorage({ backend });
  await semesters.prepare({ allowUnconfigured: true });
  let connected;
  const preview = screen(semesters.stores(semesters.read().activeId).timetable, {
    async onBeforeSetup() {
      await preview.suspend();
      await semesters.connect();
      preview.destroy();
      connected = screen(semesters.stores(semesters.read().activeId).timetable);
      await connected.ready;
      await connected.startSetup();
      return false;
    },
  });
  await preview.ready;
  assert.deepEqual(await backend.snapshot(), {});
  await preview.startSetup();
  await connected.flushDraft();
  assert.match(connected.content.innerHTML, /Add Subject/);
  assert.match(preview.content.innerHTML, /No timetable yet/);
  assert.equal(semesters.configured, true);
  const files = await backend.snapshot();
  assert.ok(files['manifest.json']);
  assert.ok(files[`semesters/${semesters.read().activeId}/draft.json`]);
});

test('suspending flushes drafts, cancellation resumes edits, and destroyed controllers ignore old events', async () => {
  const storage = memoryTimetable();
  const app = screen(storage);
  await app.ready;
  await app.startSetup();
  await app.suspend();
  const before = storage.readDraft();
  assert.ok(before);
  await app.submit('subject', { name: 'Paused edit', icon: 'chart' });
  assert.deepEqual(storage.readDraft(), before);
  app.resume();
  await app.submit('subject', { name: 'Resumed edit', icon: 'chart' });
  assert.equal(storage.readDraft().data.subjects[0].name, 'Resumed edit');
  const saved = storage.readDraft();
  app.destroy();
  await app.submit('subject', { name: 'Stale edit', icon: 'chart' });
  await app.click('subjects-next');
  await app.flushDraft();
  assert.deepEqual(storage.readDraft(), saved);
});

test('Add Timetable folder handoff preserves a restored schedule or review draft stage', async () => {
  for (const stage of ['schedule', 'review']) {
    const storage = memoryTimetable();
    const data = newTimetable();
    data.subjects = [{ id: 's', name: 'Existing draft', icon: 'chart' }];
    data.days.Monday = defaultClasses(data.subjects);
    await storage.writeDraft({ data, stage, day: 'Tuesday', initializedSchedule: true, baseSavedAt: null });
    const app = screen(storage);
    await app.ready;
    const before = storage.readDraft();
    await app.startSetup({ onlyIfEmpty: true });
    await app.flushDraft();
    assert.deepEqual(storage.readDraft(), before);
    assert.match(app.content.innerHTML, /unfinished draft has been restored/);
    app.destroy();
  }
});
