import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fixture } from './helpers/android-device.js';
import { appDom } from './helpers/app-dom.js';
import { captureAttendanceHistory, markClassAttendance, computeSubjectStats, getHistoricalClasses } from '../src/scripts/attendance/model.js';
register(new URL('./helpers/raw-loader.js', import.meta.url));
const { startApp } = await import('../src/scripts/app.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(condition) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await tick();
  }
  throw new Error('App transition did not complete');
}
async function boot(t, decorateStores = stores => stores) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 2, 8, 59, 58) });
  const data = await fixture();
  const id = data.store.read().activeId;
  const timetable = (await data.store.stores(id).timetable.read()).data;
  for (const day of Object.keys(timetable.days)) timetable.days[day] = [];
  timetable.days.Wednesday = [
    { id: 'elapsed', subjectId: 'subject-1', start: '08:00', end: '08:15' },
    { id: 'pending', subjectId: 'subject-1', start: '09:00', end: '10:00' },
    { id: 'kept', subjectId: 'subject-1', start: '13:00', end: '14:00' },
  ];
  timetable.subjects.push({ id: 'subject-2', name: 'Second subject', icon: 'code' });
  timetable.days.Monday = [{ id: 'source', subjectId: 'subject-1', start: '11:00', end: '12:00' }];
  timetable.savedAt = new Date(2026, 11, 2, 7).toISOString();
  await data.store.setTracking(id, { startedOn: '2026-12-02', endedOn: null });
  await data.store.stores(id).timetable.save(timetable);
  await data.store.stores(id).attendance.save(markClassAttendance(captureAttendanceHistory(timetable, null, new Date(), data.store.read().semesters[0].tracking), '2026-12-02', 'elapsed', 'absent', new Date()));
  const stores = data.store.stores.bind(data.store);
  t.mock.method(data.store, 'stores', id => decorateStores(stores(id)));
  const dom = await appDom();
  const timers = new Map();
  let timerId = 0;
  dom.host.setTimeout = callback => { timers.set(++timerId, callback); return timerId; };
  dom.host.clearTimeout = id => timers.delete(id);
  const app = await startApp({ ...dom, storage: data.store, backPlugin: {
    async addListener() { return { remove() {} }; },
    async setEnabled() {},
  } });
  assert.ok(app);
  t.after(() => app.destroy());
  await app.attendance.flushHistory();
  return { ...data, ...dom, app, id, timers };
}

test('manual attendance edits drain before reconciliation and remain editable after the handoff', async t => {
  const context = await boot(t);
  const { app, click, root, disk } = context;
  await prepareChange(context, 'remove');
  await click('[data-view="management"]');
  await click('[data-history-action="inspect"][data-id="elapsed"]');
  const held = holdWrite(disk);
  const marking = click('[data-modal-action="mark-verified"]');
  await held.wait();
  const saving = click('[data-action="save"]');
  await until(() => /Attendance editing will resume/.test(root.querySelector('[data-management-content]').textContent));
  assert.equal(root.querySelector('#management-view').querySelector('[data-attendance-dialog]').open, false);
  await click('[data-history-action="inspect"][data-id="elapsed"]');
  assert.equal(root.querySelector('#management-view').querySelector('[data-attendance-dialog]').open, false);
  held.release();
  await Promise.all([marking, saving]);
  delete disk.hooks.apply;
  await app.attendance.flushHistory();
  assert.equal(app.semesters.read().semesters[0].attendance.records['2026-12-02'].elapsed, 'verified');
  await click('[data-history-action="inspect"][data-id="elapsed"]');
  await click('[data-modal-action="mark-absent"]');
  await app.attendance.flushHistory();
  const restarted = disk.session().store;
  await restarted.prepare();
  const saved = restarted.read().semesters[0];
  assert.equal(saved.attendance.records['2026-12-02'].elapsed, 'absent');
  assert.equal(getHistoricalClasses(saved.attendance, '2026-12-02').some(item => item.entry.id === 'pending'), false);
});

test('failed timetable save resumes capture and legitimate attendance edits against the unchanged schedule', async t => {
  let rejectSave;
  const context = await boot(t, stores => ({ ...stores, timetable: {
    ...stores.timetable,
    save: () => new Promise((_, reject) => { rejectSave = reject; }),
  } }));
  const { app, click, root, disk } = context;
  await prepareChange(context, 'remove');
  const saving = click('[data-action="save"]');
  await until(() => rejectSave);
  t.mock.timers.setTime(new Date(2026, 11, 2, 9, 0, 1).getTime());
  await click('[data-view="attendance"]');
  rejectSave(new Error('Timetable write refused'));
  await saving;
  assert.match(root.querySelector('[data-timetable-content]').textContent, /Timetable write refused/);
  await app.attendance.flushHistory();
  await click('[data-action="inspect-class"][data-id="pending"]');
  assert.equal(root.querySelector('#attendance-view').querySelector('[data-attendance-dialog]').open, true);
  await click('[data-modal-action="mark-absent"]');
  await app.attendance.flushHistory();
  const restarted = disk.session().store;
  await restarted.prepare();
  const saved = restarted.read().semesters[0];
  assert.ok(saved.timetable.days.Wednesday.some(item => item.id === 'pending'));
  assert.equal(saved.attendance.records['2026-12-02'].pending, 'absent');
  assert.equal(getHistoricalClasses(saved.attendance, '2026-12-02').find(item => item.entry.id === 'pending').entry.start, '09:00');
});

async function prepareChange({ app, root, click }, change) {
  await click('[data-view="timetable"]');
  await click(`[data-action="review-day"][data-day="${change === 'copy' ? 'Monday' : 'Wednesday'}"]`);
  if (change === 'copy') {
    await click('[data-action="copy-day"]');
    const form = root.querySelector('[data-form="copy"]');
    form.querySelector('[value="Wednesday"]').checked = true;
    await form.emit('submit');
  } else {
    await click('[data-action="edit-class"][data-id="pending"]');
    if (change === 'remove') await click('[data-modal-action="delete-class"]');
    else {
      const form = root.querySelector('[data-form="class"]');
      form.querySelector('[name="subjectId"]').value = change === 'subject' ? 'subject-2' : 'subject-1';
      form.querySelector('[name="start"]').value = change === 'reschedule' ? '11:00' : '09:00';
      form.querySelector('[name="end"]').value = change === 'reschedule' ? '12:00' : '10:00';
      await form.emit('submit');
    }
  }
  await click('[data-action="menu"]');
  await click('[data-modal-action="review"]');
  await app.timetable.flushDraft();
}

function holdWrite(disk) {
  let release;
  let held = false;
  disk.hooks.apply = () => {
    if (!held) { held = true; return new Promise(resolve => { release = resolve; }); }
  };
  return { wait: () => until(() => release), release: () => release() };
}

for (const change of ['remove', 'reschedule', 'subject', 'copy']) {
  for (const refresh of ['attendance', 'management', 'minute']) {
    test(`${change}: ${refresh} refresh during timetable save preserves reconciled history after restart`, async t => {
      const context = await boot(t);
      const { app, click, disk, id, timers } = context;
      await prepareChange(context, change);
      if (refresh === 'minute') await click('[data-view="attendance"]');
      const held = holdWrite(disk);
      const saving = click('[data-action="save"]');
      await held.wait();
      t.mock.timers.setTime(new Date(2026, 11, 2, 9, 0, 1).getTime());
      if (refresh === 'minute') {
        assert.equal(timers.size, 1);
        [...timers.values()][0]();
      } else await click(`[data-view="${refresh}"]`);
      held.release();
      await saving;
      delete disk.hooks.apply;
      await app.attendance.flushHistory();
      const restarted = disk.session().store;
      await restarted.prepare();
      const saved = restarted.read().semesters.find(item => item.id === id);
      assert.deepEqual(saved.attendance, app.semesters.read().semesters[0].attendance);
      const history = getHistoricalClasses(saved.attendance, '2026-12-02');
      assert.equal(history.find(item => item.entry.id === 'elapsed').status, 'absent');
      const pending = history.find(item => item.entry.id === 'pending');
      if (change === 'subject') {
        assert.equal(pending.subject.id, 'subject-2');
        assert.equal(pending.entry.start, '09:00');
      } else {
        assert.equal(pending, undefined);
        const stats = computeSubjectStats(saved.timetable, saved.attendance, 'subject-1', new Date(), saved.tracking);
        assert.equal(stats.total, 1);
        assert.equal(stats.percentage, 0);
      }
      if (change === 'reschedule') assert.equal(saved.timetable.days.Wednesday.find(item => item.id === 'pending').start, '11:00');
      if (change === 'copy') assert.equal(saved.timetable.days.Wednesday[0].start, '11:00');
    });
  }
}
