import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { Capacitor } from '@capacitor/core';
import { fixture, interruptedFiles } from './helpers/android-device.js';
import { appDom } from './helpers/app-dom.js';
import { createPortableFiles, parsePortableFiles } from '../src/scripts/storage/portable-storage.js';
import { newAttendance, addDaysIso, localDateIso, captureAttendanceHistory,
  attendanceHistoryDates, computeSubjectStats, computeSemesterStats, markClassAttendance, getHistoricalClasses } from '../src/scripts/attendance/model.js';

register(new URL('./helpers/raw-loader.js', import.meta.url));
const { startApp } = await import('../src/scripts/app.js');
const backPlugin = () => ({ async addListener() { return { remove() {} }; }, async setEnabled() {} });

test('startup reports a missing native plugin before onboarding or dataset access', async t => {
  t.mock.method(Capacitor, 'getPlatform', () => 'android');
  const checked = [];
  t.mock.method(Capacitor, 'isPluginAvailable', name => { checked.push(name); return name !== 'RestoreStorage'; });
  t.mock.method(console, 'error', () => {});
  const dom = await appDom();
  assert.equal(await startApp(dom), undefined);
  assert.match(dom.root.querySelector('.loading-status').textContent, /RestoreStorage is unavailable/);
  assert.deepEqual(checked, ['DatasetStorage', 'RestoreStorage']);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(condition) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (condition()) return;
    await tick();
  }
  throw new Error('App transition did not complete');
}
const settings = '[data-view="settings"]';

async function boot(t, setup = async () => {}, { updaterPlugin } = {}) {
  const fixtureData = await fixture();
  await setup(fixtureData);
  const dom = await appDom();
  const app = await startApp({ ...dom, storage: fixtureData.store, backPlugin: backPlugin(), updaterPlugin });
  assert.ok(app, 'App startup completes');
  t.after(() => app.destroy());
  await app.attendance.flushHistory();
  await app.timetable.flushDraft();
  const click = async selector => {
    if (selector === '[data-settings-action="storage"]' && !dom.root.querySelector(selector)) {
      await dom.click('[data-settings-action="storage-backup"]');
    }
    await dom.click(selector);
  };
  return { ...fixtureData, ...dom, app, click };
}

async function selectFolder(root, click) {
  const selecting = click('[data-settings-action="storage"]');
  await until(() => root.querySelector('.storage-setup'));
  const panel = root.querySelector('.storage-setup');
  await panel.querySelectorAll('button').find(button => button.textContent === 'Select storage folder').emit('click');
  if (root.querySelector('.storage-setup') && !root.querySelector('[data-selection-recovery]')) {
    await panel.querySelectorAll('button').find(button => button.textContent === 'Not now').emit('click');
  }
  return selecting;
}

test('draft discard blocks new edits, duplicate discard and dismissal until the native write completes', async t => {
  const { app, root, click, disk } = await boot(t);
  await click('[data-view="timetable"]');
  await click('[data-action="edit-timetable"]');
  await click('[data-action="menu"]');
  await app.timetable.flushDraft();
  const original = structuredClone(app.semesters.read().semesters[0]);
  let release;
  disk.hooks.apply = () => {
    if (!release) return new Promise(resolve => { release = resolve; });
  };
  const discarding = click('[data-modal-action="discard"]');
  await until(() => release);
  const dialog = root.querySelector('[data-timetable-dialog]');
  const subjects = root.querySelector('[data-modal-action="subjects"]');
  // Emit directly to test the controller guard as well as disabled controls.
  await subjects.emit('click');
  const addSubject = root.querySelector('[data-action="add-subject"]');
  if (addSubject) {
    await addSubject.emit('click');
    const form = root.querySelector('[data-form="subject"]');
    form.querySelector('[name="name"]').value = 'Fresh edit during discard';
    form.querySelector('[name="icon"]').value = 'code';
    await form.emit('submit');
  }
  assert.doesNotMatch(root.querySelector('[data-timetable-content]').textContent, /Fresh edit during discard/);
  assert.equal(app.timetable.isBusy(), true);
  assert.equal(subjects.disabled, true);
  let cancelled = false;
  await dialog.emit('cancel', { preventDefault() { cancelled = true; } });
  assert.equal(cancelled, true);
  await dialog.querySelector('[data-close-dialog]').emit('click');
  assert.equal(dialog.open, true);
  assert.equal(app.timetable.handleBack(), true);
  assert.equal(dialog.open, true);
  await root.querySelector('[data-modal-action="discard"]').emit('click');
  release();
  await discarding;
  delete disk.hooks.apply;
  await app.timetable.flushDraft();
  const saved = app.semesters.read().semesters[0];
  assert.equal(saved.draft, null);
  assert.deepEqual(saved.timetable, original.timetable);
  assert.deepEqual(saved.attendance, original.attendance);
  assert.equal(app.timetable.isBusy(), false);
  assert.equal(dialog.open, false);
  await click('[data-action="edit-timetable"]');
  await click('[data-action="menu"]');
  await click('[data-modal-action="subjects"]');
  await click('[data-action="add-subject"]');
  const form = root.querySelector('[data-form="subject"]');
  form.querySelector('[name="name"]').value = 'Legitimate edit after discard';
  form.querySelector('[name="icon"]').value = 'code';
  await form.emit('submit');
  await app.timetable.flushDraft();
  const restarted = disk.session().store;
  await restarted.prepare();
  assert.ok(restarted.read().semesters[0].draft.data.subjects.some(item => item.name === 'Legitimate edit after discard'));
});

test('navigation and lifecycle draft flushes wait for discard without recreating its pending candidate', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app, root, click, disk } = await boot(t);
  await click('[data-view="timetable"]');
  await click('[data-action="edit-timetable"]');
  await app.timetable.flushDraft();
  await click('[data-action="day"][data-day="Tuesday"]');
  await click('[data-action="menu"]');
  assert.ok(app.timetable.unsavedDraft());
  let release;
  disk.hooks.apply = () => {
    if (!release) return new Promise(resolve => { release = resolve; });
  };
  const discarding = click('[data-modal-action="discard"]');
  await until(() => release);
  await click('[data-view="attendance"]');
  let flushed = false;
  const flushing = app.timetable.flushDraft().then(() => { flushed = true; });
  root.hidden = true;
  await root.emit('visibilitychange');
  await tick();
  assert.equal(flushed, false);
  release();
  await Promise.all([discarding, flushing]);
  delete disk.hooks.apply;
  await app.timetable.flushDraft();
  const restarted = disk.session().store;
  await restarted.prepare();
  assert.equal(restarted.read().semesters[0].draft, null);
  assert.equal(app.timetable.unsavedDraft(), null);
  assert.equal(app.timetable.isBusy(), false);
});

test('foreground validation during draft discard does not reopen the completed discard menu', async t => {
  const { app, root, click, disk } = await boot(t);
  await click('[data-view="timetable"]');
  await click('[data-action="edit-timetable"]');
  await app.timetable.flushDraft();
  await click('[data-action="menu"]');
  let release;
  disk.hooks.apply = () => {
    if (!release) return new Promise(resolve => { release = resolve; });
  };
  const discarding = click('[data-modal-action="discard"]');
  await until(() => release);
  const dialog = root.querySelector('[data-timetable-dialog]');
  const validating = root.emit('visibilitychange');
  await until(() => !dialog.open);
  release();
  await Promise.all([discarding, validating]);
  delete disk.hooks.apply;
  await app.timetable.flushDraft();
  assert.equal(dialog.open, false);
  assert.equal(app.semesters.read().semesters[0].draft, null);
  assert.ok(root.querySelector('[data-action="edit-timetable"]'));
  assert.equal(app.timetable.isBusy(), false);
});

test('foreground validation detects unchanged timetable corruption before showing cached recommendations', async t => {
  const { app, disk, root, click } = await boot(t);
  root.hidden = true;
  await root.emit('visibilitychange');
  const id = app.semesters.read().activeId;
  disk.folders.A[`semesters/${id}/timetable.json`] += ' ';
  const changed = structuredClone(disk.folders.A);
  root.hidden = false;
  await root.emit('visibilitychange');
  assert.equal(app.semesters.connectionUnavailable, true);
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /percentage|safe-badge|class-row/);
  assert.match(root.querySelector('[data-attendance-content]').textContent, /integrity|checksum|changed outside/i);
  assert.deepEqual(disk.folders.A, changed);
  await click(settings);
  assert.match(root.querySelector('[data-settings-content]').textContent, /integrity|checksum|changed outside/i);
  assert.ok(root.querySelector('[data-settings-action="storage"]'));
});

test('foreground checks pause cached views until a healthy folder is validated without rewriting it', async t => {
  const { app, disk, root, click } = await boot(t);
  const before = structuredClone(disk.folders.A);
  let release;
  let reads = 0;
  disk.hooks.read = name => {
    if (name !== 'A') return;
    reads++;
    return new Promise(resolve => { release = resolve; });
  };
  const validating = root.emit('visibilitychange');
  await until(() => release);
  assert.match(root.querySelector('[data-attendance-content]').textContent, /Checking the data folder/);
  await click('[data-view="management"]');
  assert.doesNotMatch(root.querySelector('[data-management-content]').innerHTML, /percentage|safe-badge|class-row/);
  await root.emit('visibilitychange');
  assert.equal(reads, 1, 'Duplicate foreground events share the outstanding check');
  release();
  await validating;
  await app.attendance.flushHistory();
  assert.equal(app.semesters.connectionUnavailable, false);
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').textContent, /Checking the data folder/);
  assert.deepEqual(disk.folders.A, before);
});

test('foreground validation retains timetable commits and their reconciled attendance snapshots', async t => {
  for (const change of ['rename', 'remove', 'reschedule']) {
    await t.test(change, async t => {
      t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 2, 8, 30) });
      const today = '2026-12-02';
      const { app, disk, root, click } = await boot(t, async ({ store }) => {
        const id = store.read().activeId;
        const scoped = store.stores(id);
        const saved = (await scoped.timetable.read()).data;
        for (const day of Object.keys(saved.days)) saved.days[day] = [];
        saved.days.Wednesday = [
          { id: 'elapsed', subjectId: 'subject-1', start: '08:00', end: '08:15' },
          { id: 'pending', subjectId: 'subject-1', start: '09:00', end: '10:00' },
          { id: 'kept', subjectId: 'subject-1', start: '13:00', end: '14:00' },
        ];
        saved.savedAt = new Date(2026, 11, 2, 7).toISOString();
        await store.setTracking(id, { startedOn: today, endedOn: today });
        await scoped.timetable.save(saved);
        await scoped.attendance.save(markClassAttendance(captureAttendanceHistory(saved, null), today, 'elapsed', 'absent'));
      });
      await click('[data-view="timetable"]');
      if (change === 'rename') {
        await click('[data-action="edit-timetable"]');
        await click('[data-action="menu"]');
        await click('[data-modal-action="subjects"]');
        await click('[data-action="edit-subject"]');
        const form = root.querySelector('[data-form="subject"]');
        form.querySelector('[name="name"]').value = 'Revised subject';
        form.querySelector('[name="icon"]').value = 'chart';
        await form.emit('submit');
      } else {
        await click('[data-action="review-day"][data-day="Wednesday"]');
        await click('[data-action="edit-class"][data-id="pending"]');
        if (change === 'remove') await click('[data-modal-action="delete-class"]');
        else {
          const form = root.querySelector('[data-form="class"]');
          form.querySelector('[name="subjectId"]').value = 'subject-1';
          form.querySelector('[name="start"]').value = '11:00';
          form.querySelector('[name="end"]').value = '12:00';
          await form.emit('submit');
        }
      }
      await click('[data-action="menu"]');
      await click('[data-modal-action="review"]');
      await app.timetable.flushDraft();
      let release;
      disk.hooks.apply = () => {
        if (!release) return new Promise(resolve => { release = resolve; });
      };
      const saving = click('[data-action="save"]');
      await until(() => release);
      const foreground = root.emit('visibilitychange');
      assert.match(root.querySelector('[data-attendance-content]').textContent, /Checking the data folder/);
      release();
      await Promise.all([saving, foreground]);
      delete disk.hooks.apply;
      const committed = app.semesters.read().semesters[0];
      assert.deepEqual(app.timetable.getSaved(), committed.timetable);
      await app.attendance.flushHistory();
      assert.deepEqual(app.semesters.read().semesters[0].attendance, committed.attendance, 'Resumed controller must retain the committed attendance snapshot');
      if (change === 'rename') {
        assert.match(root.querySelector('[data-attendance-content]').textContent, /Revised subject/);
        assert.equal(getHistoricalClasses(committed.attendance, today)[0].subject.name, 'Original', 'BUG-005 elapsed identity stays frozen');
      }
      t.mock.timers.setTime(new Date(2026, 11, 2, 9, 30).getTime());
      await app.attendance.flushHistory();
      const crossed = app.semesters.read().semesters[0].attendance;
      const pending = getHistoricalClasses(crossed, today).find(item => item.entry.id === 'pending');
      if (change === 'rename') assert.equal(pending.subject.name, 'Revised subject');
      else assert.equal(pending, undefined, 'Removed/rescheduled class must not reappear at its old start time');
      t.mock.timers.setTime(new Date(2026, 11, 3, 8).getTime());
      const restarted = disk.session().store;
      await restarted.prepare();
      const saved = restarted.read().semesters[0];
      const history = captureAttendanceHistory(saved.timetable, saved.attendance, new Date(), saved.tracking);
      const classes = getHistoricalClasses(history, today);
      assert.deepEqual(classes.map(item => item.entry.id), change === 'remove' ? ['elapsed', 'kept'] : ['elapsed', 'pending', 'kept']);
      if (change === 'reschedule') assert.equal(classes[1].entry.start, '11:00');
      assert.equal(classes[0].status, 'absent');
      assert.equal(computeSubjectStats(saved.timetable, history, 'subject-1', new Date(), saved.tracking).total, change === 'remove' ? 2 : 3);
    });
  }
});

test('healthy foreground validation preserves unfinished timetable dialogs and their field values', async t => {
  for (const action of ['edit-subject', 'add-subject', 'edit-class', 'add-class', 'copy-day']) {
    await t.test(action, async t => {
      t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 7, 8) });
      const { app, disk, root, click } = await boot(t);
      await click('[data-view="timetable"]');
      await click('[data-action="edit-timetable"]');
      if (action.includes('subject')) {
        await click('[data-action="menu"]');
        await click('[data-modal-action="subjects"]');
      }
      await click(`[data-action="${action}"]`);
      const dialog = root.querySelector('[data-timetable-dialog]');
      const form = dialog.querySelector('form');
      const values = action.includes('subject') ? { name: 'Unsubmitted subject', icon: 'database' }
        : action.includes('class') ? { subjectId: 'subject-1', start: '15:00', end: '16:00' } : {};
      for (const [name, value] of Object.entries(values)) form.querySelector(`[name="${name}"]`).value = value;
      if (action === 'copy-day') form.querySelector('[value="Tuesday"]').checked = true;
      await app.timetable.flushDraft();
      const before = structuredClone(disk.folders.A);
      for (let cycle = 0; cycle < 2; cycle++) {
        root.hidden = true;
        await root.emit('visibilitychange');
        let release;
        disk.hooks.read = () => new Promise(resolve => { release = resolve; });
        root.hidden = false;
        const foreground = root.emit('visibilitychange');
        await until(() => release);
        assert.equal(dialog.open, false, 'Editing stays blocked during validation');
        await form.emit('submit');
        assert.deepEqual(disk.folders.A, before, 'Unsubmitted fields cannot save during validation');
        await root.emit('visibilitychange');
        delete disk.hooks.read;
        release();
        await foreground;
        assert.equal(dialog.open, true, 'Healthy validation restores the unfinished dialog');
        assert.equal(dialog.querySelector('form'), form, 'Keep the form DOM rather than rebuilding model values');
        for (const [name, value] of Object.entries(values)) assert.equal(form.querySelector(`[name="${name}"]`).value, value);
        if (action === 'copy-day') assert.equal(form.querySelector('[value="Tuesday"]').checked, true);
        assert.deepEqual(disk.folders.A, before, 'Healthy validation does not submit or rewrite input');
      }
      await form.emit('submit');
      await app.timetable.flushDraft();
      assert.equal(dialog.open, false);
      const draft = app.semesters.stores(app.semesters.read().activeId).timetable.readDraft();
      if (action.includes('subject')) assert.ok(draft.data.subjects.some(subject => subject.name === values.name && subject.icon === values.icon));
      else if (action.includes('class')) assert.ok(draft.data.days.Monday.some(entry => entry.start === values.start && entry.end === values.end));
      else assert.equal(draft.data.days.Tuesday.length, draft.data.days.Monday.length);
      assert.equal(app.timetable.handleBack(), true, 'Back returns from the workflow after submission');
      app.timetable.resume();
      assert.equal(dialog.open, false, 'A later resume must not reopen a submitted dialog');
    });
  }
});

test('paused timetable dialogs stay closed on integrity failure, navigation away or destruction', async t => {
  for (const outcome of ['integrity failure', 'navigation away', 'destruction']) {
    await t.test(outcome, async t => {
      const { app, disk, root, click } = await boot(t);
      await click('[data-view="timetable"]');
      await click('[data-action="edit-timetable"]');
      await click('[data-action="menu"]');
      await click('[data-modal-action="subjects"]');
      await click('[data-action="edit-subject"]');
      const dialog = root.querySelector('[data-timetable-dialog]');
      dialog.querySelector('[name="name"]').value = 'Keep unsubmitted';
      await app.timetable.flushDraft();
      if (outcome === 'integrity failure') {
        const id = app.semesters.read().activeId;
        disk.folders.A[`semesters/${id}/timetable.json`] += ' ';
      }
      const before = structuredClone(disk.folders.A);
      let release;
      disk.hooks.read = () => new Promise(resolve => { release = resolve; });
      const foreground = root.emit('visibilitychange');
      await until(() => release);
      assert.equal(dialog.open, false);
      if (outcome === 'navigation away') await click(settings);
      if (outcome === 'destruction') app.destroy();
      delete disk.hooks.read;
      release();
      await foreground;
      assert.equal(dialog.open, false);
      assert.deepEqual(disk.folders.A, before);
      if (outcome === 'integrity failure') {
        assert.equal(app.semesters.connectionUnavailable, true);
        await dialog.querySelector('form').emit('submit');
        assert.deepEqual(disk.folders.A, before, 'Blocked forms cannot mutate corrupt storage');
      }
      if (outcome === 'navigation away') {
        await click('[data-view="timetable"]');
        app.timetable.resume();
        assert.equal(dialog.open, false, 'Navigation intentionally dismisses the dialog');
      }
      if (outcome === 'destruction') {
        app.timetable.resume();
        assert.equal(dialog.open, false, 'Destroyed controllers cannot restore dialogs');
      }
    });
  }
});

test('foreground detects missing, unexpected and valid externally revised datasets without adopting stale caches', async t => {
  for (const mutation of ['missing', 'unexpected', 'valid revision', 'attendance checksum']) {
    await t.test(mutation, async t => {
      const { app, disk, root } = await boot(t);
      const id = app.semesters.read().activeId;
      if (mutation === 'missing') delete disk.folders.A[`semesters/${id}/timetable.json`];
      if (mutation === 'unexpected') disk.folders.A['external.json'] = '{}';
      if (mutation === 'attendance checksum') disk.folders.A[`semesters/${id}/attendance.json`] += ' ';
      if (mutation === 'valid revision') {
        const data = await parsePortableFiles(disk.folders.A);
        data.semesters[0].name = 'External semester';
        data.revision = crypto.randomUUID();
        disk.folders.A = await createPortableFiles(data);
      }
      const changed = structuredClone(disk.folders.A);
      await root.emit('visibilitychange');
      assert.equal(app.semesters.connectionUnavailable, true);
      assert.throws(() => app.semesters.read(), /unavailable/);
      assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /percentage|safe-badge|class-row/);
      assert.deepEqual(disk.folders.A, changed);
    });
  }
});

test('a rejected routine save immediately hides recommendations and exposes existing recovery options', async t => {
  const { app, disk, root, click } = await boot(t);
  const id = app.semesters.read().activeId;
  const original = structuredClone(disk.folders.A);
  disk.folders.A[`semesters/${id}/timetable.json`] += ' ';
  const changed = structuredClone(disk.folders.A);
  await assert.rejects(app.semesters.rename(id, 'Unrelated'), /integrity/);
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /percentage|safe-badge|class-row/);
  await click(settings);
  const opening = click('[data-settings-action="storage"]');
  await until(() => root.querySelector('.storage-setup'));
  const panel = root.querySelector('.storage-setup');
  const button = label => panel.querySelectorAll('button').find(button => button.textContent === label);
  await button('Recovery for connected folder').emit('click');
  assert.equal(button('Restore from folder or ZIP file').hidden, false);
  await button('Recover interrupted operation').emit('click');
  assert.match(panel.textContent, /checksum/);
  assert.deepEqual(disk.folders.A, changed, 'Recovery never repairs external corruption automatically');
  // The owner restores the original bytes externally, then explicitly retries.
  disk.folders.A = original;
  await button('Retry folder access').emit('click');
  await opening;
  assert.equal(app.semesters.connectionUnavailable, false);
  await app.attendance.flushHistory();
  await click('[data-view="attendance"]');
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').textContent, /integrity|Checking the data folder/);
  assert.deepEqual(disk.folders.A, original);
});

test('a foreground return during a cancelled folder prompt still validates before resuming cached views', async t => {
  const { app, disk, root, click } = await boot(t);
  const id = app.semesters.read().activeId;
  await click(settings);
  const opening = click('[data-settings-action="storage"]');
  await until(() => root.querySelector('.storage-setup'));
  root.hidden = true;
  await root.emit('visibilitychange');
  disk.folders.A[`semesters/${id}/timetable.json`] += ' ';
  const changed = structuredClone(disk.folders.A);
  root.hidden = false;
  await root.emit('visibilitychange');
  await root.querySelector('.storage-setup').querySelectorAll('button').find(button => button.textContent === 'Not now').emit('click');
  await opening;
  assert.equal(app.semesters.connectionUnavailable, true);
  await click('[data-view="attendance"]');
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /percentage|safe-badge|class-row/);
  assert.deepEqual(disk.folders.A, changed);
});

test('another background/foreground cycle during a pending check requires a fresh snapshot', async t => {
  const { app, disk, plugin, root } = await boot(t);
  const id = app.semesters.read().activeId;
  const read = plugin.read;
  let release;
  let reads = 0;
  plugin.read = async options => {
    const snapshot = await read(options);
    if (++reads === 1) await new Promise(resolve => { release = resolve; });
    return snapshot;
  };
  const validating = root.emit('visibilitychange');
  await until(() => release);
  root.hidden = true;
  await root.emit('visibilitychange');
  disk.folders.A[`semesters/${id}/timetable.json`] += ' ';
  const changed = structuredClone(disk.folders.A);
  root.hidden = false;
  await root.emit('visibilitychange');
  release();
  await validating;
  assert.equal(reads, 2);
  assert.equal(app.semesters.connectionUnavailable, true);
  assert.deepEqual(disk.folders.A, changed);
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /percentage|safe-badge|class-row/);
});

test('Settings folder selection offers recovery for a newly selected interrupted dataset', async t => {
  const { app, disk, root, click } = await boot(t);
  disk.folders.B = await interruptedFiles(disk.folders.B);
  const before = structuredClone(disk.folders);
  await click(settings);
  const opening = selectFolder(root, click);
  await until(() => root.querySelector('[data-selection-recovery]'));
  const dialog = root.querySelector('[data-selection-recovery]');
  assert.equal(dialog.attributes.role, 'dialog');
  assert.deepEqual(dialog.querySelectorAll('button').map(button => button.textContent), ['Recover data', 'Cancel']);
  assert.equal(disk.reference, 'A');
  await dialog.querySelectorAll('button').find(button => button.textContent === 'Cancel').emit('click');
  await opening;
  assert.equal(app.semesters.read().settings.theme, 'dark');
  assert.equal(app.semesters.selectionRecovery, null);
  assert.deepEqual(disk.folders, before);
});

test('Settings folder selection and fresh-install Add Timetable recover the selected folder', async t => {
  for (const entry of ['storage', 'fresh-storage', 'fresh-timetable']) {
    const fresh = entry.startsWith('fresh-');
    const { app, disk, root, click } = await boot(t, async ({ disk }) => {
      if (fresh) disk.reference = null;
    });
    disk.folders.B = await interruptedFiles(disk.folders.B);
    const originalA = structuredClone(disk.folders.A);
    const previousData = app.semesters.read();
    const previousController = app.timetable;
    if (entry !== 'fresh-timetable') await click(settings);
    const opening = click(entry === 'fresh-timetable' ? '[data-action="open-timetable"]'
      : '[data-settings-action="storage"]');
    if (entry === 'storage' || entry === 'fresh-storage' || entry === 'fresh-timetable') {
      await until(() => root.querySelector('.storage-setup'));
      await root.querySelector('.storage-setup').querySelectorAll('button').find(button => button.textContent === 'Select storage folder').emit('click');
    }
    await until(() => root.querySelector('[data-selection-recovery]'));
    const dialog = root.querySelector('[data-selection-recovery]');
    assert.equal(dialog.open, true);
    assert.match(dialog.textContent, /B contains an interrupted operation/);
    assert.equal(root.querySelector('.storage-setup').querySelector('[role="progressbar"]').hidden, true);
    assert.deepEqual(app.semesters.read(), previousData);
    assert.equal(disk.reference, fresh ? null : 'A');
    await dialog.querySelectorAll('button').find(button => button.textContent === 'Recover data').emit('click');
    await opening;
    await until(() => app.timetable !== previousController);
    await app.timetable.ready;
    assert.equal(disk.reference, 'B');
    assert.equal(app.semesters.selectionRecovery, null);
    assert.equal(app.semesters.read().semesters[0].name, 'Other semester');
    assert.equal(app.semesters.read().semesters[0].timetable.subjects[0].name, 'Other');
    assert.deepEqual(disk.folders.A, originalA);
    assert.ok(!Object.keys(disk.folders.B).some(path => path.startsWith('transactions/')));
    assert.equal(root.querySelector('[data-selection-recovery]'), null);
    app.destroy();
  }
});

test('actual recovery dialog keeps failed recovery and external conflicts cancellable without affecting A', async t => {
  for (const failure of ['damaged', 'permission', 'external-race']) {
    const { app, disk, root, click } = await boot(t);
    disk.folders.B = await interruptedFiles(disk.folders.B);
    await click(settings);
    const opening = selectFolder(root, click);
    await until(() => root.querySelector('[data-selection-recovery]'));
    const dialog = root.querySelector('[data-selection-recovery]');
    if (failure === 'damaged') {
      const path = Object.keys(disk.folders.B).find(path => path.includes('/before/'));
      disk.folders.B[path] = '{bad';
    } else if (failure === 'permission') {
      disk.hooks.apply = () => { throw new Error('Permission revoked'); };
    } else {
      disk.hooks.apply = () => { disk.folders.B['semesters/index.json'] = '{"external":"preserve"}'; };
    }
    const before = structuredClone(disk.folders);
    await dialog.querySelectorAll('button').find(button => button.textContent === 'Recover data').emit('click');
    assert.equal(dialog.open, true);
    assert.match(dialog.textContent, /Existing files were preserved/);
    assert.equal(disk.reference, 'A');
    assert.equal(app.semesters.connectionUnavailable, false);
    assert.equal(app.semesters.read().settings.theme, 'dark');
    if (failure === 'external-race') before.B['semesters/index.json'] = '{"external":"preserve"}';
    assert.deepEqual(disk.folders, before);
    await dialog.querySelectorAll('button').find(button => button.textContent === 'Cancel').emit('click');
    await opening;
    assert.equal(app.semesters.selectionRecovery, null);
    assert.deepEqual(disk.folders, before);
    delete disk.hooks.apply;
    await click('[data-view="attendance"]');
    await click(settings);
    assert.match(root.querySelector('[data-settings-content]').innerHTML, /data-settings-action="(?:storage-backup|storage)"/);
    app.destroy();
  }
});

test('failed selected recovery can be retried from the same UI dialog without selecting again', async t => {
  const { app, disk, root, click } = await boot(t);
  disk.folders.B = await interruptedFiles(disk.folders.B);
  await click(settings);
  const opening = selectFolder(root, click);
  await until(() => root.querySelector('[data-selection-recovery]'));
  const dialog = root.querySelector('[data-selection-recovery]');
  const recover = dialog.querySelectorAll('button').find(button => button.textContent === 'Recover data');
  disk.hooks.apply = () => { throw new Error('Temporarily unavailable'); };
  await recover.emit('click');
  assert.equal(dialog.open, true);
  delete disk.hooks.apply;
  disk.hooks.select = () => { throw new Error('Must reuse the retained selection'); };
  await recover.emit('click');
  await opening;
  assert.equal(disk.reference, 'B');
  assert.equal(app.semesters.selectionRecovery, null);
});

test('startup folder selection can cancel recovery and then recover without any previously loaded dataset', async t => {
  const { disk } = await fixture();
  disk.reference = null;
  disk.folders.B = await interruptedFiles(disk.folders.B);
  const before = structuredClone(disk.folders);
  const dom = await appDom();
  dom.host.location.hash = '#storage';
  const store = disk.session().store;
  const starting = startApp({ ...dom, storage: store, backPlugin: backPlugin() });
  await until(() => dom.root.querySelector('.storage-setup'));
  const panel = dom.root.querySelector('.storage-setup');
  const select = panel.querySelectorAll('button').find(button => button.textContent === 'Select storage folder');
  await select.emit('click');
  let dialog = dom.root.querySelector('[data-selection-recovery]');
  assert.equal(dialog.open, true);
  await dialog.querySelectorAll('button').find(button => button.textContent === 'Cancel').emit('click');
  assert.equal(store.selectionRecovery, null);
  assert.equal(disk.reference, null);
  assert.deepEqual(disk.folders, before);
  assert.throws(() => store.read(), /Connect a valid storage folder/);
  assert.equal(dom.root.querySelector('[data-selection-recovery]'), null);
  await select.emit('click');
  dialog = dom.root.querySelector('[data-selection-recovery]');
  await dialog.querySelectorAll('button').find(button => button.textContent === 'Recover data').emit('click');
  const app = await starting;
  assert.ok(app);
  t.after(() => app.destroy());
  assert.equal(disk.reference, 'B');
  assert.equal(app.semesters.read().semesters[0].name, 'Other semester');
  assert.deepEqual(disk.folders.A, before.A);
});

test('dialog cancellation cannot interrupt an active selected-folder recovery', async t => {
  const { app, disk, root, click } = await boot(t);
  disk.folders.B = await interruptedFiles(disk.folders.B);
  await click(settings);
  const opening = selectFolder(root, click);
  await until(() => root.querySelector('[data-selection-recovery]'));
  const dialog = root.querySelector('[data-selection-recovery]');
  let release;
  let applying = false;
  const hold = new Promise(resolve => { release = resolve; });
  disk.hooks.apply = async () => { applying = true; await hold; };
  const recovering = dialog.querySelectorAll('button').find(button => button.textContent === 'Recover data').emit('click');
  await until(() => applying);
  await dialog.emit('cancel');
  await dialog.querySelectorAll('button').find(button => button.textContent === 'Cancel').emit('click');
  assert.equal(dialog.open, true);
  assert.equal(disk.reference, 'A');
  release();
  await recovering;
  await opening;
  assert.equal(disk.reference, 'B');
  assert.equal(app.semesters.selectionRecovery, null);
});

test('actual app startup and Settings opening replace every controller and preserve the old folder', async t => {
  const { app, disk, click, root } = await boot(t);
  const original = structuredClone(disk.folders.A);
  const old = app.timetable;
  await click(settings);
  await selectFolder(root, click);
  assert.equal(disk.reference, 'B');
  assert.notEqual(app.timetable, old);
  assert.match(root.querySelector('[data-settings-content]').innerHTML, /Data folder opened/);
  assert.match(root.querySelector('[data-timetable-content]').innerHTML, /unfinished draft has been restored/);
  assert.deepEqual(disk.folders.A, original);
});

test('failed history and draft writes cannot lock the actual Settings picker; unsaved work stays isolated and exportable', async t => {
  const { app, disk, click, root } = await boot(t);
  await click('[data-view="timetable"]');
  await click('[data-action="edit-timetable"]');
  disk.hooks.apply = name => { if (name === 'A') throw new Error('SAF permission revoked'); };
  await assert.rejects(app.timetable.flushDraft(), /revoked/);
  // Simulate access loss for reads as well, so a pre-switch snapshot would fail.
  disk.hooks.read = name => { if (name === 'A') throw new Error('SAF permission revoked'); };
  const original = structuredClone(disk.folders.A);
  await click(settings);
  await selectFolder(root, click);
  assert.equal(disk.reference, 'B');
  assert.deepEqual(disk.folders.A, original);
  assert.equal(app.recoveryChanges().length, 1);
  assert.match(app.recoveryChanges()[0].name, /^A · /);
  assert.match(root.querySelector('[data-settings-content]').innerHTML, /kept only while Bunkish stays open/);
  const unsaved = structuredClone(app.recoveryChanges()[0].data);
  disk.backupResult = { cancelled: true };
  await click('[data-settings-action="save-recovery"]');
  assert.equal(app.recoveryChanges().length, 1);
  disk.backupResult = { verified: false };
  await click('[data-settings-action="save-recovery"]');
  assert.equal(app.recoveryChanges().length, 1);
  delete disk.backupResult;
  await click('[data-settings-action="save-recovery"]');
  assert.equal(app.recoveryChanges().length, 0);
  assert.equal(disk.backups.at(-1).name, 'B');
  assert.equal(JSON.parse(disk.backups.at(-1).files['semesters/index.json']).semesters[0].name, unsaved.semesters[0].name);
  assert.deepEqual(disk.folders.A, original);
});

test('Reconnect reports success; a failed target exposes no old-folder recovery and cancelling leaves Settings usable', async t => {
  const { app, disk, click, root } = await boot(t);
  await click(settings);
  const opening = click('[data-settings-action="storage"]');
  await until(() => root.querySelector('.storage-setup'));
  const panel = root.querySelector('.storage-setup');
  const select = panel.querySelectorAll('button').find(button => button.textContent === 'Select storage folder');
  disk.folders.B = { 'manifest.json': '{bad' };
  const original = structuredClone(disk.folders.A);
  await select.emit('click');
  const actions = panel.querySelectorAll('button').filter(button => !button.hidden).map(button => button.textContent);
  assert.deepEqual(actions, ['Select storage folder', 'Not now']);
  await panel.querySelectorAll('button').find(button => button.textContent === 'Not now').emit('click');
  await opening;
  assert.deepEqual(disk.folders.A, original);
  assert.equal(app.semesters.read().settings.theme, 'dark');
  disk.next = 'A';
  const reconnecting = click('[data-settings-action="storage"]');
  await until(() => root.querySelector('.storage-setup'));
  await root.querySelector('.storage-setup').querySelectorAll('button').find(button => button.textContent === 'Select storage folder').emit('click');
  await reconnecting;
  assert.match(root.querySelector('[data-settings-content]').innerHTML, /Data folder opened/);
});

test('uncertain native activation hides old attendance, recommendations and dataset actions until re-selection', async t => {
  const { app, disk, plugin, click, root } = await boot(t);
  await click('[data-view="timetable"]');
  await click('[data-action="edit-timetable"]');
  disk.hooks.apply = name => { if (name === 'A') throw new Error('Unmounted'); };
  await assert.rejects(app.timetable.flushDraft());
  disk.hooks.afterAccept = () => {
    plugin.status = async () => { throw new Error('Bridge disconnected'); };
    throw new Error('Lost activation reply');
  };
  await click(settings);
  await selectFolder(root, click);
  assert.equal(app.semesters.connectionUncertain, true);
  assert.throws(() => app.semesters.read(), /Confirm/);
  await assert.rejects(app.timetable.flushDraft());
  assert.match(root.querySelector('[data-timetable-content]').textContent, /Confirm your data folder/);
  await click('[data-view="attendance"]');
  const html = root.querySelector('[data-attendance-content]').innerHTML;
  assert.match(root.querySelector('[data-attendance-content]').textContent, /Confirm your data folder/);
  assert.doesNotMatch(html, /safe-badge|class-row|percentage|can bunk/i);
  await click(settings);
  assert.doesNotMatch(root.querySelector('[data-settings-content]').innerHTML, /data-settings-action="(?:backup|restore|semesters)"/);
  assert.match(root.querySelector('[data-settings-content]').textContent, /only while Bunkish stays open/);
  const retained = structuredClone(app.recoveryChanges());
  const backupCount = disk.backups.length;
  await click('[data-settings-action="save-recovery"]');
  assert.match(root.querySelector('[data-settings-content]').textContent, /Confirm a data folder/);
  assert.deepEqual(app.recoveryChanges(), retained);
  assert.equal(disk.backups.length, backupCount);
  delete disk.hooks.afterAccept;
  await selectFolder(root, click);
  assert.equal(app.semesters.connectionUncertain, false);
  assert.equal(app.semesters.read().settings.theme, 'light');
});

test('Preview Add Timetable opens an existing schedule/review draft without rewinding it', async t => {
  for (const stage of ['schedule', 'review']) {
    const { app, disk, click, root } = await boot(t, async ({ disk, store }) => {
      const data = store.read();
      data.semesters[0].timetable = null;
      data.semesters[0].attendance = null;
      data.semesters[0].draft = { ...JSON.parse(disk.folders.B[`semesters/${data.activeId}/draft.json`]), stage };
      disk.folders.B = await createPortableFiles(data);
      disk.reference = null;
    });
    assert.equal(app.semesters.configured, false);
    const opening = click('[data-action="open-timetable"]');
    await until(() => root.querySelector('.storage-setup'));
    await root.querySelector('.storage-setup').querySelectorAll('button').find(button => button.textContent === 'Select storage folder').emit('click');
    await opening;
    await until(() => app.semesters.configured);
    // Add Timetable's event delegates asynchronously to the mounted controller.
    await app.timetable.ready;
    await tick();
    await app.timetable.flushDraft();
    const id = app.semesters.read().activeId;
    assert.equal(JSON.parse(disk.folders.B[`semesters/${id}/draft.json`]).stage, stage);
    assert.match(root.querySelector('[data-timetable-content]').innerHTML, /unfinished draft has been restored/);
    app.destroy();
  }
});

test('failed manual attendance edits survive the history queue failure and cannot leak into the next folder', async t => {
  const { app, disk, click, root } = await boot(t, async ({ store }) => {
    const saved = store.read().semesters[0].timetable;
    saved.savedAt = addDaysIso(localDateIso(), -21) + 'T00:00:00.000Z';
    await store.stores(store.read().activeId).timetable.save(saved);
    await store.stores(store.read().activeId).attendance.save(newAttendance(addDaysIso(localDateIso(), -14)));
    await store.setTracking(store.read().activeId, { startedOn: addDaysIso(localDateIso(), -14), endedOn: null });
  });
  await click('[data-view="management"]');
  const inspect = root.querySelector('[data-history-action="inspect"]');
  assert.ok(inspect);
  const { date, id } = inspect.dataset;
  await inspect.emit('click');
  disk.hooks.apply = name => { if (name === 'A') throw new Error('Unmounted'); };
  const original = structuredClone(disk.folders.A);
  await click('[data-modal-action="mark-absent"]');
  assert.match(root.querySelector('#management-view').querySelector('[data-dialog-error]').textContent, /Unmounted/);
  await click(settings);
  await selectFolder(root, click);
  assert.equal(disk.reference, 'B');
  const changes = app.recoveryChanges();
  assert.equal(changes.length, 1);
  assert.equal(changes[0].data.semesters[0].attendance.records[date][id], 'absent');
  assert.deepEqual(disk.folders.A, original);
  assert.equal(app.semesters.read().semesters[0].attendance.records[date]?.[id], undefined);
});

test('returning to an unchanged original folder retries retained work only there', async t => {
  const { app, disk, click, root } = await boot(t);
  await click('[data-view="timetable"]');
  await click('[data-action="edit-timetable"]');
  disk.hooks.apply = name => { if (name === 'A') throw new Error('Unmounted'); };
  await assert.rejects(app.timetable.flushDraft());
  await click(settings);
  await selectFolder(root, click);
  await app.attendance.flushHistory();
  const other = structuredClone(disk.folders.B);
  delete disk.hooks.apply;
  disk.next = 'A';
  await selectFolder(root, click);
  await app.timetable.flushDraft();
  assert.equal(app.semesters.read().semesters[0].draft.stage, 'schedule');
  assert.equal(app.recoveryChanges().length, 0);
  assert.deepEqual(disk.folders.B, other);
});

test('external revisions prevent retained edits from overwriting the reconnected folder', async t => {
  const { app, disk, click, root } = await boot(t);
  await click('[data-view="timetable"]');
  await click('[data-action="edit-timetable"]');
  disk.hooks.apply = name => { if (name === 'A') throw new Error('External changes'); };
  await assert.rejects(app.timetable.flushDraft());
  await click(settings);
  await selectFolder(root, click);
  const external = await parsePortableFiles(disk.folders.A);
  external.revision = crypto.randomUUID();
  external.semesters[0].timetable.subjects[0].name = 'Edited outside Bunkish';
  // Publish consistent pending snapshots; automatic history capture should not
  // create an unrelated save just because the external subject name changed.
  const item = external.semesters[0];
  item.attendance = captureAttendanceHistory(item.timetable, item.attendance, new Date(), item.tracking);
  disk.folders.A = await createPortableFiles(external);
  const changed = structuredClone(disk.folders.A);
  delete disk.hooks.apply;
  disk.next = 'A';
  await selectFolder(root, click);
  await app.timetable.flushDraft();
  await app.attendance.flushHistory();
  assert.equal(app.timetable.getSaved().subjects[0].name, 'Edited outside Bunkish');
  assert.equal(app.recoveryChanges().length, 1);
  assert.deepEqual(disk.folders.A, changed);
});

test('failed connected-folder retries can be cancelled without rendering stale recommendations or crashing Settings', async t => {
  const { app, disk, click, root } = await boot(t);
  await click(settings);
  const opening = click('[data-settings-action="storage"]');
  await until(() => root.querySelector('.storage-setup'));
  const panel = root.querySelector('.storage-setup');
  await panel.querySelectorAll('button').find(button => button.textContent === 'Recovery for connected folder').emit('click');
  disk.hooks.read = name => { if (name === 'A') throw new Error('Removed device'); };
  await panel.querySelectorAll('button').find(button => button.textContent === 'Retry folder access').emit('click');
  await panel.querySelectorAll('button').find(button => button.textContent === 'Not now').emit('click');
  await opening;
  assert.equal(app.semesters.connectionUnavailable, true);
  assert.match(root.querySelector('[data-settings-content]').innerHTML, /Confirm your data folder/);
  await click('[data-view="attendance"]');
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /percentage|safe-badge/);
  await click(settings);
  await selectFolder(root, click);
  assert.equal(disk.reference, 'B');
  assert.equal(app.semesters.connectionUnavailable, false);
});

test('cancelling a reconnect panel after uncertain activation never brings old recommendations back', async t => {
  const { app, disk, plugin, click, root } = await boot(t);
  await click(settings);
  const opening = click('[data-settings-action="storage"]');
  await until(() => root.querySelector('.storage-setup'));
  disk.hooks.afterAccept = () => {
    plugin.status = async () => { throw new Error('No status'); };
    throw new Error('No reply');
  };
  const panel = root.querySelector('.storage-setup');
  await panel.querySelectorAll('button').find(button => button.textContent === 'Select storage folder').emit('click');
  await panel.querySelectorAll('button').find(button => button.textContent === 'Not now').emit('click');
  await opening;
  await click('[data-view="attendance"]');
  assert.match(root.querySelector('[data-attendance-content]').textContent, /Confirm your data folder/);
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /percentage|safe-badge/);
  assert.throws(() => app.semesters.read(), /Confirm/);
});

test('Settings folder selection initializes only the explicitly selected empty folder', async t => {
  const { app, disk, click, root } = await boot(t, async ({ disk }) => { disk.folders.B = {}; });
  const original = structuredClone(disk.folders.A);
  await click(settings);
  assert.deepEqual(disk.folders.B, {});
  const opening = click('[data-settings-action="storage"]');
  await until(() => root.querySelector('.storage-setup'));
  await root.querySelector('.storage-setup').querySelectorAll('button').find(button => button.textContent === 'Select storage folder').emit('click');
  await opening;
  assert.equal(disk.reference, 'B');
  assert.ok(disk.folders.B['manifest.json']);
  assert.equal(app.timetable.getSaved(), null);
  assert.deepEqual(disk.folders.A, original);
});

test('actual startup can select a healthy folder while the remembered authoritative folder is revoked', async t => {
  const { disk, store } = await fixture();
  const dom = await appDom();
  const original = structuredClone(disk.folders.A);
  disk.hooks.read = name => { if (name === 'A') throw new Error('Permission revoked at startup'); };
  const starting = startApp({ ...dom, storage: store, backPlugin: backPlugin() });
  await until(() => dom.root.querySelector('.storage-setup'));
  await dom.root.querySelector('.storage-setup').querySelectorAll('button').find(button => button.textContent === 'Select storage folder').emit('click');
  const app = await starting;
  assert.ok(app);
  t.after(() => app.destroy());
  assert.equal(app.semesters.read().settings.theme, 'light');
  assert.equal(disk.reference, 'B');
  assert.deepEqual(disk.folders.A, original);
});

test('externally corrupted active JSON cannot prevent Settings opening an independent healthy dataset', async t => {
  const { app, disk, click, root } = await boot(t);
  disk.folders.A['app-settings.json'] += ' ';
  const changed = structuredClone(disk.folders.A);
  await click(settings);
  await selectFolder(root, click);
  assert.equal(disk.reference, 'B');
  assert.equal(app.semesters.read().settings.theme, 'light');
  assert.deepEqual(disk.folders.A, changed);
});

test('pending activation cannot display old recommendations while the native reply is outstanding', async t => {
  const { app, disk, click, root } = await boot(t);
  let release;
  let activating = false;
  disk.hooks.beforeAccept = () => { activating = true; return new Promise(resolve => { release = resolve; }); };
  await click(settings);
  const opening = selectFolder(root, click);
  await until(() => activating);
  const setup = root.querySelector('.storage-setup');
  assert.equal(setup.querySelector('[role="progressbar"]').hidden, false);
  assert.match(setup.querySelector('[role="status"]').textContent, /Setting up your data folder and checking files…/);
  await click('[data-view="attendance"]');
  assert.match(root.querySelector('[data-attendance-content]').textContent, /paused until it finishes/);
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /percentage|safe-badge/);
  release();
  await opening;
  assert.equal(disk.reference, 'B');
  assert.equal(app.semesters.read().settings.theme, 'light');
});

test('an unverifiable opaque-provider target does not reactivate stale data from the revoked old folder', async t => {
  const { app, disk, click, root } = await boot(t);
  const before = structuredClone(disk.folders);
  disk.hooks.beforeAccept = () => { throw Object.assign(new Error('Cannot verify separate folders after permission loss'), { code: 'ACTIVE_FOLDER_UNAVAILABLE' }); };
  await click(settings);
  await selectFolder(root, click);
  assert.equal(app.semesters.connectionUnavailable, true);
  assert.throws(() => app.semesters.read(), /unavailable/);
  await click('[data-view="attendance"]');
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /percentage|safe-badge/);
  assert.deepEqual(disk.folders, before);
});

test('completed semester history and calculations survive actual app switching and a fresh Android storage session', async t => {
  let first;
  let second;
  let tracking;
  let original;
  const { app, disk, click, root } = await boot(t, async ({ store }) => {
    first = store.read().activeId;
    const saved = store.read().semesters[0].timetable;
    saved.savedAt = '2020-01-01T00:00:00.000Z';
    tracking = { startedOn: '2020-01-01', endedOn: '2020-01-31' };
    await store.stores(first).timetable.save(saved);
    await store.setTracking(first, tracking);
    let attendance = captureAttendanceHistory(saved, null, new Date(2020, 0, 31, 20), tracking);
    const date = attendanceHistoryDates(attendance)[0];
    attendance = markClassAttendance(attendance, date, saved.days.Monday[0].id, 'absent');
    await store.stores(first).attendance.save(attendance);
    second = await store.create('Current semester');
    original = await store.exportPortableFiles();
  });
  const path = `semesters/${first}/attendance.json`;
  const expected = app.semesters.read().semesters[0];
  const subject = computeSubjectStats(expected.timetable, expected.attendance, 'subject-1', new Date(), tracking);
  const semester = computeSemesterStats(expected.timetable, expected.attendance, new Date(), tracking);
  assert.equal(disk.folders.A[path], original[path]);
  assert.match(root.querySelector('[data-attendance-content]').innerHTML, /Semester ended on 2020-01-31/);
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').innerHTML, /data-action="inspect-class"/);
  await click(settings);
  await click('[data-settings-action="semesters"]');
  for (const id of [second, first, second, first]) {
    await click(`[data-settings-action="switch"][data-id="${id}"]`);
    await app.attendance.flushHistory();
    assert.equal(app.semesters.read().semesters[0].tracking.endedOn, tracking.endedOn);
    assert.equal(app.semesters.read().semesters[1].tracking.endedOn, null);
  }
  assert.equal(disk.folders.A[path], original[path]);
  app.destroy();
  const dom = await appDom();
  const restarted = await startApp({ ...dom, storage: disk.session().store, backPlugin: backPlugin() });
  assert.ok(restarted);
  t.after(() => restarted.destroy());
  await restarted.attendance.flushHistory();
  const item = restarted.semesters.read().semesters[0];
  assert.deepEqual(item.tracking, tracking);
  assert.equal(disk.folders.A[path], original[path]);
  assert.deepEqual(computeSubjectStats(item.timetable, item.attendance, 'subject-1', new Date(), item.tracking), subject);
  assert.deepEqual(computeSemesterStats(item.timetable, item.attendance, new Date(), item.tracking), semester);
});

test('Settings ends and reopens the selected semester, refreshes calculations and keeps existing history', async t => {
  const startedOn = addDaysIso(localDateIso(), -28);
  const endedOn = addDaysIso(localDateIso(), -14);
  const { app, disk, click, root } = await boot(t, async ({ store }) => {
    const id = store.read().activeId;
    const saved = store.read().semesters[0].timetable;
    saved.savedAt = `${startedOn}T00:00:00.000Z`;
    await store.stores(id).timetable.save(saved);
    await store.stores(id).attendance.save(newAttendance(startedOn));
    await store.setTracking(id, { startedOn, endedOn: null });
  });
  const id = app.semesters.read().activeId;
  const path = `semesters/${id}/attendance.json`;
  const original = disk.folders.A[path];
  const originalData = JSON.parse(original);
  await click(settings);
  await click('[data-settings-action="semesters"]');
  await click(`[data-settings-action="options"][data-id="${id}"]`);
  await click('[data-semester-action="end"]');
  const form = root.querySelector('[data-tracking-form]');
  assert.equal(form.querySelector('[name="startedOn"]').value, startedOn);
  form.querySelector('[name="endedOn"]').value = endedOn;
  await form.emit('submit');
  await app.attendance.flushHistory();
  assert.equal(root.querySelector('[data-settings-dialog]').open, false);
  assert.equal(app.semesters.read().activeId, id);
  assert.deepEqual(app.semesters.read().semesters[0].tracking, { startedOn, endedOn });
  assert.equal(disk.folders.A[path], original);
  assert.match(root.querySelector('[data-attendance-content]').innerHTML, new RegExp(`Semester ended on ${endedOn}`));
  assert.match(root.querySelector('[data-management-content]').innerHTML, /outside this semester’s tracking dates/);
  const item = app.semesters.read().semesters[0];
  assert.ok(computeSubjectStats(item.timetable, item.attendance, 'subject-1', new Date(), item.tracking).total
    < computeSubjectStats(item.timetable, item.attendance, 'subject-1', new Date()).total);
  await click(`[data-settings-action="options"][data-id="${id}"]`);
  await click('[data-semester-action="confirm-reopen"]');
  assert.match(root.querySelector('[data-settings-dialog]').textContent, /since the previous end date/);
  await click('[data-semester-action="cancel"]');
  assert.equal(app.semesters.read().semesters[0].tracking.endedOn, endedOn);
  await click(`[data-settings-action="options"][data-id="${id}"]`);
  await click('[data-semester-action="confirm-reopen"]');
  await click('[data-semester-action="reopen"]');
  await app.attendance.flushHistory();
  assert.deepEqual(app.semesters.read().semesters[0].tracking, { startedOn, endedOn: null });
  assert.deepEqual(app.semesters.read().semesters[0].attendance, originalData);
  const nextSession = disk.session().store;
  await nextSession.prepare();
  assert.deepEqual(nextSession.read().semesters[0].tracking, { startedOn, endedOn: null });
});

test('failed lifecycle writes keep the date editor open and preserve the authoritative semester', async t => {
  const { app, disk, click, root } = await boot(t);
  const id = app.semesters.read().activeId;
  await click(settings);
  await click('[data-settings-action="semesters"]');
  await click(`[data-settings-action="options"][data-id="${id}"]`);
  await click('[data-semester-action="end"]');
  const before = app.semesters.read();
  const files = structuredClone(disk.folders.A);
  disk.hooks.apply = () => { throw new Error('SAF permission revoked'); };
  await root.querySelector('[data-tracking-form]').emit('submit');
  assert.equal(root.querySelector('[data-settings-dialog]').open, true);
  assert.match(root.querySelector('#settings-view').querySelector('[data-dialog-error]').textContent, /SAF permission revoked/);
  assert.deepEqual(app.semesters.read(), before);
  assert.deepEqual(disk.folders.A, files);
  delete disk.hooks.apply;
});


test('blocked Settings exports retained edits without reopening a damaged folder', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 7, 8) });
  const { app, disk, click, root } = await boot(t);
  await click('[data-view="timetable"]');
  await click('[data-action="edit-timetable"]');
  disk.hooks.apply = () => { throw new Error('Unavailable'); };
  await assert.rejects(app.timetable.flushDraft());
  const id = app.semesters.read().activeId;
  disk.folders.A[`semesters/${id}/timetable.json`] += ' ';
  await root.emit('visibilitychange');
  await click(settings);
  assert.equal(app.semesters.connectionUnavailable, true);
  const retained = structuredClone(app.recoveryChanges());
  assert.equal(retained.length, 1);
  const before = structuredClone(disk.folders);
  const content = root.querySelector('[data-settings-content]');
  assert.match(content.textContent, /only while Bunkish stays open/);
  assert.ok(content.querySelector('[data-settings-action="save-recovery"]'));
  disk.backupResult = { cancelled: true };
  await click('[data-settings-action="save-recovery"]');
  assert.match(content.textContent, /Recovery backup cancelled/);
  assert.deepEqual(app.recoveryChanges(), retained);
  disk.backupResult = { verified: false };
  await click('[data-settings-action="save-recovery"]');
  assert.match(content.textContent, /could not be verified/);
  assert.deepEqual(app.recoveryChanges(), retained);
  delete disk.backupResult;
  await click('[data-settings-action="save-recovery"]');
  assert.match(content.textContent, /Recovery backup saved and verified/);
  assert.equal(app.recoveryChanges().length, 0);
  assert.equal(content.querySelector('[data-settings-action="save-recovery"]'), null);
  const exported = await parsePortableFiles(disk.backups.at(-1).files);
  assert.deepEqual(exported.semesters, retained[0].data.semesters);
  assert.deepEqual(disk.folders, before);
  assert.equal(app.semesters.connectionUnavailable, true);
});

test('General preference propagates without remounting, survives SAF restart, and leaves records unchanged', async t => {
  const { app, root, click, disk } = await boot(t, async ({ store }) => {
    const id = store.read().activeId;
    await store.setTracking(id, { startedOn: '2026-12-01', endedOn: null });
  });
  const controller = app.attendance;
  const before = structuredClone(app.semesters.read().semesters);
  const attendanceContent = root.querySelector('[data-attendance-content]');
  const originalMarkup = attendanceContent.innerHTML;
  await click(settings);
  await click('[data-settings-action="general"]');
  await click('[data-settings-action="toggle-unverified"]');
  assert.equal(app.attendance, controller, 'Preference changes refresh the existing controller');
  assert.equal(app.semesters.read().settings.treatUnverifiedAsPresent, false);
  assert.equal(app.semesters.read().settings.theme, 'dark');
  assert.equal(root.querySelector('[role="switch"]').attributes['aria-checked'], 'false');
  assert.notEqual(attendanceContent.innerHTML, originalMarkup);
  assert.match(attendanceContent.innerHTML, /0.0%/);
  assert.deepEqual(app.semesters.read().semesters, before);
  const persisted = await parsePortableFiles(disk.folders.A);
  assert.equal(persisted.settings.treatUnverifiedAsPresent, false);
  assert.deepEqual(persisted.semesters, before);
  assert.equal(JSON.parse(disk.folders.A['app-settings.json']).preferences.treatUnverifiedAsPresent, false);

  app.destroy();
  const session = disk.session();
  const restartedDom = await appDom();
  const restarted = await startApp({ ...restartedDom, storage: session.store, backPlugin: backPlugin() });
  t.after(() => restarted.destroy());
  await restarted.attendance.flushHistory();
  assert.match(restartedDom.root.querySelector('[data-attendance-content]').innerHTML, /0.0%/);
  await restartedDom.click(settings);
  await restartedDom.click('[data-settings-action="general"]');
  assert.equal(restartedDom.root.querySelector('[role="switch"]').attributes['aria-checked'], 'false');
  await restartedDom.click('[data-settings-action="toggle-unverified"]');
  assert.equal(restarted.semesters.read().settings.treatUnverifiedAsPresent, true);
  assert.match(restartedDom.root.querySelector('[data-attendance-content]').innerHTML, /100.0%/);
  assert.deepEqual(restarted.semesters.read().semesters, before);
});

test('optimistic attendance updates before SAF completes and concurrent updater settings survive rapid toggles', async t => {
  const updaterPlugin = {
    async addListener() { return { remove() {} }; },
    async getInfo() { return { version: '0.1.0', lastAutomaticCheck: Date.now() }; },
  };
  const { app, root, click, disk } = await boot(t, async ({ store }) => {
    await store.setTracking(store.read().activeId, { startedOn: '2026-12-01', endedOn: null });
  }, { updaterPlugin });
  await app.updater.ready;
  const before = structuredClone(disk.folders.A);
  let release;
  disk.hooks.apply = () => {
    if (!release) return new Promise(resolve => { release = resolve; });
  };
  await click(settings);
  await click('[data-settings-action="general"]');
  const first = click('[data-settings-action="toggle-unverified"]');
  await until(() => release);
  assert.equal(root.querySelector('[role="switch"]').attributes['aria-checked'], 'false');
  assert.equal(root.querySelector('[role="switch"]').disabled, false);
  assert.match(root.querySelector('[data-attendance-content]').innerHTML, /0.0%/);
  assert.deepEqual(disk.folders.A, before, 'Visible state updates before any file mutation');
  assert.equal(app.semesters.read().settings.treatUnverifiedAsPresent, undefined);
  const second = click('[data-settings-action="toggle-unverified"]');
  assert.equal(root.querySelector('[role="switch"]').attributes['aria-checked'], 'true');
  assert.match(root.querySelector('[data-attendance-content]').innerHTML, /100.0%/);
  await click('[data-settings-action="back"]');
  await click('[data-settings-action="updates"]');
  const updates = click('[data-settings-action="toggle-updates"]');
  await until(() => app.updater.saving);
  await click('[data-settings-action="back"]');
  await click('[data-settings-action="general"]');
  const third = click('[data-settings-action="toggle-unverified"]');
  assert.match(root.querySelector('[data-attendance-content]').innerHTML, /0.0%/);
  release();
  await Promise.all([first, second, updates, third]);
  delete disk.hooks.apply;
  assert.equal(root.querySelector('[role="switch"]').attributes['aria-checked'], 'false');
  const persisted = await parsePortableFiles(disk.folders.A);
  assert.deepEqual(persisted.settings, { theme: 'dark', automaticallyCheckUpdates: false, treatUnverifiedAsPresent: false });
  assert.equal(app.updater.enabled, false);
  assert.equal(app.semesters.isBusy(), false);
});

test('an interrupted optimistic save hides unconfirmed calculations and preserves the journal for explicit recovery', async t => {
  const { app, root, click, disk } = await boot(t);
  const before = structuredClone(disk.folders.A);
  let reads = 0;
  disk.hooks.read = () => { if (++reads === 2) throw new Error('Lost response after publishing files'); };
  await click(settings);
  await click('[data-settings-action="general"]');
  await click('[data-settings-action="toggle-unverified"]');
  assert.equal(app.semesters.connectionUnavailable, true);
  assert.match(root.querySelector('[data-attendance-content]').textContent, /integrity|unconfirmed/i);
  assert.match(root.querySelector('[data-settings-content]').textContent, /Existing files|recover|Confirm your data folder/i);
  assert.equal(root.querySelector('[role="switch"]'), null, 'No guessed preference is shown as confirmed');
  assert.ok(Object.keys(disk.folders.A).some(path => path.startsWith('transactions/')));
  delete disk.hooks.read;
  const interrupted = structuredClone(disk.folders.A);
  const restarted = disk.session().store;
  await assert.rejects(restarted.prepare(), { code: 'RECOVERY_REQUIRED' });
  assert.deepEqual(disk.folders.A, interrupted, 'Neither the failure handler nor restart discards recovery data');
  await restarted.recover();
  assert.deepEqual(disk.folders.A, before, 'Explicit recovery restores the original authoritative files');
});


test('relocated Storage shows the accepted folder and creates a validated backup through the native boundary', async t => {
  const { app, disk, root, click } = await boot(t);
  await click(settings);
  assert.equal(root.querySelector('[data-settings-action="backup"]'), null);
  assert.equal(root.querySelector('[data-settings-action="open-folder"]'), null);
  await click('[data-settings-action="storage-backup"]');
  assert.equal(root.querySelector('[data-folder-location]').textContent, 'Internal storage / Documents/A');
  await click('[data-settings-action="backup"]');
  assert.match(root.querySelector('[data-settings-content]').textContent, /Backup saved and verified/);
  assert.deepEqual(await parsePortableFiles(disk.backups.at(-1).files), app.semesters.read());
  await selectFolder(root, click);
  await click('[data-settings-action="storage-backup"]');
  assert.equal(root.querySelector('[data-folder-location]').textContent, 'Internal storage / Documents/B');
  disk.next = null;
  const selecting = click('[data-settings-action="storage"]');
  await until(() => root.querySelector('.storage-setup'));
  const panel = root.querySelector('.storage-setup');
  await panel.querySelectorAll('button').find(button => button.textContent === 'Select storage folder').emit('click');
  await panel.querySelectorAll('button').find(button => button.textContent === 'Not now').emit('click');
  await selecting;
  await click('[data-settings-action="storage-backup"]');
  assert.equal(root.querySelector('[data-folder-location]').textContent, 'Internal storage / Documents/B');
});

test('failed Settings mount releases loading guards, clears partial or destroyed controllers, and allows retry', async t => {
  const { app, root, click } = await boot(t, async ({ store }) => {
    await store.create('Semester 2');
  });
  const [firstId, secondId] = app.semesters.read().semesters.map(item => item.id);
  const previousAttendance = app.attendance;
  const previousTimetable = app.timetable;
  const originalStores = app.semesters.stores.bind(app.semesters);
  let failSecondMount = true;
  app.semesters.stores = id => {
    const stores = originalStores(id);
    if (id === secondId && failSecondMount) {
      failSecondMount = false;
      return {
        ...stores,
        get timetable() { throw new Error('Mount setup failed'); },
      };
    }
    return stores;
  };

  await click(settings);
  await click('[data-settings-action="semesters"]');
  await click(`[data-settings-action="switch"][data-id="${secondId}"]`);
  await tick();

  assert.match(root.querySelector('[data-settings-content]').textContent, /Mount setup failed/);
  assert.equal(app.attendance, null);
  assert.equal(app.timetable, null);
  assert.equal(app.settings.isBusy(), false);
  assert.equal(root.querySelector('#attendance-view').hidden, true);
  assert.equal(root.querySelector('#settings-view').hidden, false);

  await click('[data-view="attendance"]');
  assert.match(root.querySelector('[data-attendance-content]').textContent, /Could not load the active semester views/);
  assert.doesNotMatch(root.querySelector('[data-attendance-content]').textContent, /Business Communication/);
  await click('[data-view="timetable"]');
  assert.match(root.querySelector('[data-timetable-content]').textContent, /Could not load the active semester views/);
  await click('[data-view="management"]');
  assert.match(root.querySelector('[data-management-content]').textContent, /Could not load the active semester views/);

  root.hidden = true;
  await root.emit('visibilitychange');
  root.hidden = false;
  await root.emit('visibilitychange');
  assert.match(root.querySelector('[data-attendance-content]').textContent, /Could not load the active semester views/);

  await click(settings);
  await click('[data-settings-action="back"]');
  await click('[data-settings-action="general"]');
  await click('[data-settings-action="toggle-unverified"]');
  assert.equal(app.semesters.read().settings.treatUnverifiedAsPresent, false);
  assert.doesNotMatch(root.querySelector('[data-settings-content]').textContent, /Please wait/);
  await click('[data-settings-action="back"]');
  await click('[data-settings-action="semesters"]');
  await click(`[data-settings-action="switch"][data-id="${firstId}"]`);

  assert.ok(app.attendance && app.attendance !== previousAttendance);
  assert.ok(app.timetable && app.timetable !== previousTimetable);
  assert.equal(app.settings.isBusy(), false);
  await click('[data-view="attendance"]');
  assert.match(root.querySelector('[data-attendance-content]').textContent, /Overall Semester/);
  await click('[data-view="timetable"]');
  assert.match(root.querySelector('[data-timetable-content]').textContent, /Monday1 class/);
  assert.equal(app.timetable.getSaved().subjects[0].name, 'Original');
});

test('failed forced Settings mount and folder-selection mount keep guards clean for recovery', async t => {
  t.mock.method(console, 'error', () => {});
  const { app, disk, root, click } = await boot(t, async ({ store }) => {
    const id = store.read().activeId;
    await store.setTracking(id, { startedOn: '2026-12-01', endedOn: '2026-12-05' });
  });
  const id = app.semesters.read().activeId;
  const originalStores = app.semesters.stores.bind(app.semesters);
  let remainingFailures = 2;
  app.semesters.stores = targetId => {
    if (remainingFailures > 0) {
      remainingFailures--;
      throw new Error('Forced mount failed');
    }
    return originalStores(targetId);
  };

  await click(settings);
  await click('[data-settings-action="semesters"]');
  await click(`[data-settings-action="options"][data-id="${id}"]`);
  await click('[data-semester-action="confirm-reopen"]');
  await click('[data-semester-action="reopen"]');
  await tick();

  assert.equal(app.semesters.read().semesters[0].tracking.endedOn, null);
  assert.match(root.querySelector('[data-settings-content]').textContent, /Semester reopened\. Restart Bunkish to reload the updated views\./);
  assert.equal(app.attendance, null);
  assert.equal(app.timetable, null);
  assert.equal(app.settings.isBusy(), false);

  await click('[data-settings-action="back"]');
  await selectFolder(root, click);
  assert.match(root.querySelector('[data-settings-content]').textContent, /Forced mount failed/);
  assert.doesNotMatch(root.querySelector('[data-settings-content]').textContent, /finish loading/);
  assert.equal(app.attendance, null);
  assert.equal(app.timetable, null);
  assert.equal(app.settings.isBusy(), false);
  assert.match(root.querySelector('[data-attendance-content]').textContent, /Confirm your data folder/);

  disk.next = 'B';
  await selectFolder(root, click);
  assert.ok(app.attendance);
  assert.ok(app.timetable);
  assert.equal(app.settings.isBusy(), false);
  await click('[data-view="attendance"]');
  assert.match(root.querySelector('[data-attendance-content]').textContent, /Overall Semester/);
  await click('[data-view="timetable"]');
  assert.match(root.querySelector('[data-timetable-content]').textContent, /Your unfinished draft has been restored/);
  assert.equal(app.timetable.getSaved().subjects[0].name, 'Other');
});

test('settling optimistic attendance preferences updates open pending-class and historical popups on success and rollback', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 9, 10, 30) });
  const { app, root, click, disk } = await boot(t, async ({ store }) => {
    const id = store.read().activeId;
    await store.setTracking(id, { startedOn: '2026-11-11', endedOn: null });
    const days = Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(d => [d, []]));
    days.Wednesday = [
      { id: 'c-ec-early', subjectId: 's-ec', start: '09:00', end: '10:00' },
      { id: 'c-ec-next', subjectId: 's-ec', start: '11:10', end: '12:10' },
    ];
    await store.stores(id).timetable.save({
      schemaVersion: 1,
      subjects: [{ id: 's-ec', name: 'Economics', icon: 'chart' }],
      days,
      savedAt: '2026-11-11T08:00:00.000Z',
    });
    await store.stores(id).attendance.save(newAttendance('2026-11-11'));
  });

  // 1. Successful optimistic save while an upcoming (pending) class popup is open.
  let releaseWrite;
  disk.hooks.apply = () => new Promise(resolve => { releaseWrite = resolve; });
  await click(settings);
  await click('[data-settings-action="general"]');
  const firstToggle = click('[data-settings-action="toggle-unverified"]');
  await until(() => releaseWrite);
  assert.equal(Boolean(root.querySelector('[data-view="attendance"]').disabled), false);

  await click('[data-view="attendance"]');
  await click('[data-action="inspect-class"][data-id="c-ec-next"]');
  const attendanceDialog = root.querySelector('#attendance-view').querySelector('[data-attendance-dialog]');
  assert.equal(attendanceDialog.open, true);
  assert.match(attendanceDialog.textContent, /Upcoming today/);
  assert.match(attendanceDialog.textContent, /0\.0%/);
  assert.match(attendanceDialog.textContent, /0 classes/);

  releaseWrite();
  disk.hooks.apply = undefined;
  await firstToggle;
  await until(() => app.semesters.read().settings.treatUnverifiedAsPresent === false);
  assert.equal(attendanceDialog.open, true);
  assert.match(attendanceDialog.textContent, /Upcoming today/);
  assert.match(attendanceDialog.textContent, /0\.0%/);
  assert.match(attendanceDialog.textContent, /0 classes/);
  assert.match(root.querySelector('[data-attendance-content]').textContent, /0\.0%/);

  // 2. Failed optimistic save rolls back an open upcoming (pending) class popup.
  await attendanceDialog.querySelector('[data-close-dialog]').emit('click');
  const originalPatchSettings = app.semesters.patchSettings.bind(app.semesters);
  let rejectWrite;
  app.semesters.patchSettings = () => new Promise((_, reject) => { rejectWrite = reject; });
  await click(settings);
  const secondToggle = click('[data-settings-action="toggle-unverified"]');
  await until(() => rejectWrite);

  await click('[data-view="attendance"]');
  await click('[data-action="inspect-class"][data-id="c-ec-next"]');
  assert.equal(attendanceDialog.open, true);
  assert.match(attendanceDialog.textContent, /100\.0%/);
  assert.match(attendanceDialog.textContent, /3 classes/);

  app.semesters.patchSettings = originalPatchSettings;
  rejectWrite(new Error('Preference write failed'));
  await secondToggle;
  await until(() => /0\.0%/.test(root.querySelector('[data-attendance-content]').textContent));
  assert.equal(attendanceDialog.open, true);
  assert.match(attendanceDialog.textContent, /Upcoming today/);
  assert.match(attendanceDialog.textContent, /0\.0%/);
  assert.match(attendanceDialog.textContent, /0 classes/);

  // 3. Historical class popup (today's date in Management) updates on success and rollback.
  await attendanceDialog.querySelector('[data-close-dialog]').emit('click');
  let releaseHistorySave;
  disk.hooks.apply = () => new Promise(resolve => { releaseHistorySave = resolve; });
  await click(settings);
  const thirdToggle = click('[data-settings-action="toggle-unverified"]');
  await until(() => releaseHistorySave);

  await click('[data-view="management"]');
  await click('[data-history-action="inspect"][data-id="c-ec-early"]');
  const historyDialog = root.querySelector('#management-view').querySelector('[data-attendance-dialog]');
  assert.equal(historyDialog.open, true);
  assert.match(historyDialog.textContent, /Unverified \(counts as present\)/);
  assert.match(historyDialog.textContent, /100\.0%/);
  assert.match(historyDialog.textContent, /3 classes/);

  releaseHistorySave();
  disk.hooks.apply = undefined;
  await thirdToggle;
  await until(() => app.semesters.read().settings.treatUnverifiedAsPresent === true);
  assert.equal(historyDialog.open, true);
  assert.match(historyDialog.textContent, /Unverified \(counts as present\)/);
  assert.match(historyDialog.textContent, /100\.0%/);
  assert.match(historyDialog.textContent, /3 classes/);

  await historyDialog.querySelector('[data-close-dialog]').emit('click');
  let rejectHistorySave;
  app.semesters.patchSettings = () => new Promise((_, reject) => { rejectHistorySave = reject; });
  await click(settings);
  const fourthToggle = click('[data-settings-action="toggle-unverified"]');
  await until(() => rejectHistorySave);

  await click('[data-view="management"]');
  await click('[data-history-action="inspect"][data-id="c-ec-early"]');
  assert.equal(historyDialog.open, true);
  assert.match(historyDialog.textContent, /Unverified \(does not count as present\)/);
  assert.match(historyDialog.textContent, /0\.0%/);
  assert.match(historyDialog.textContent, /0 classes/);

  app.semesters.patchSettings = originalPatchSettings;
  rejectHistorySave(new Error('Preference write failed'));
  await fourthToggle;
  await until(() => /Unverified \(counts as present\)/.test(historyDialog.textContent));
  assert.equal(historyDialog.open, true);
  assert.match(historyDialog.textContent, /100\.0%/);
  assert.match(historyDialog.textContent, /3 classes/);
});
