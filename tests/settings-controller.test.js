import { memoryRepository, memoryBackend } from './helpers/storage.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './helpers/android-device.js';
import { createRestoreManager } from '../src/scripts/storage/restore.js';
import { parsePortableFiles } from '../src/scripts/storage/portable-storage.js';
import { setupSettings } from '../src/scripts/settings/controller.js';

function element() {
  return { events: {}, innerHTML: '', textContent: '', hidden: true, open: false,
    addEventListener(name, handler) { this.events[name] = handler; },
    querySelectorAll() { return []; },
    showModal() { this.open = true; }, close() { this.open = false; }, focus() {} };
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
async function until(condition) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('Settings operation did not complete');
}
async function screen(restoration = null, { onChange = async () => {}, onPreferencesChange = () => {}, onReconnect = async () => {}, semesters = null } = {}) {
  semesters ??= await memoryRepository();
  const content = element();
  const dialog = element();
  const body = element();
  const error = element();
  const title = element();
  const close = element();
  const view = element();
  let busy = false;
  const changes = [];
  const preferences = [];
  content.querySelector = () => element();
  view.querySelector = selector => ({ '[data-settings-content]': content, '[data-settings-dialog]': dialog })[selector];
  dialog.querySelector = selector => ({ '[data-dialog-content]': body, '[data-dialog-error]': error,
    '[data-close-dialog]': close, h2: title })[selector];
  const controller = setupSettings({ querySelector: () => view, defaultView: {
    FormData: class { constructor(form) { this.form = form; } get() { return this.form.name; } },
  } }, semesters, { restoration, onReconnect, onPreferencesChange: () => { preferences.push(controller.readPreferences()); onPreferencesChange(); }, onChange: async (id, options) => { changes.push(id); await onChange(id, options); }, isBusy: () => busy });
  return {
    ...controller, semesters, content, dialog, body, error, changes, preferences,
    setBusy(value) { busy = value; },
    async click(action, id) {
      await content.events.click({ target: { closest: () => ({ dataset: { settingsAction: action, id } }) } });
    },
    async modal(action, id) {
      await body.events.click({ target: { closest: () => ({ dataset: { semesterAction: action, id } }) } });
    },
    async submit(name, id = '') {
      await body.events.submit({ preventDefault() {}, target: { dataset: { id }, name } });
    },
  };
}

test('Settings lists customizable semesters, switches the active one, and keeps IDs when renamed', async () => {
  const app = await screen();
  assert.match(app.content.innerHTML, /Settings/);
  await app.click('semesters');
  assert.match(app.content.innerHTML, /Semester 1/);
  assert.match(app.content.innerHTML, /semester-active/);
  await app.click('add');
  await app.submit('Summer <term>');
  const second = app.semesters.read().semesters[1].id;
  assert.match(app.content.innerHTML, /Summer &lt;term&gt;/);
  await app.click('switch', second);
  assert.equal(app.semesters.read().activeId, second);
  assert.equal(app.changes.at(-1), second);
  await app.click('options', second);
  await app.modal('rename', second);
  await app.submit('New name', second);
  assert.equal(app.semesters.read().semesters[1].id, second);
  assert.equal(app.semesters.read().semesters[1].name, 'New name');
});

test('deletion requires a warning and explicit confirmation, and can be cancelled', async () => {
  const app = await screen();
  const original = app.semesters.read().activeId;
  await app.click('semesters');
  await app.click('options', original);
  await app.modal('confirm-delete', original);
  assert.equal(app.semesters.read().semesters.length, 1);
  assert.match(app.body.innerHTML, /attendance records/);
  assert.doesNotMatch(app.body.innerHTML, /recovery copy/);
  await app.modal('cancel');
  assert.equal(app.semesters.read().activeId, original);
  assert.equal(app.dialog.open, false);
  await app.click('options', original);
  await app.modal('confirm-delete', original);
  await app.modal('delete', original);
  assert.notEqual(app.semesters.read().activeId, original);
  assert.equal(app.dialog.open, false);
});

test('switching waits for an in-progress save and invalid names remain editable', async () => {
  const app = await screen();
  const original = app.semesters.read().activeId;
  const second = await app.semesters.create('Second');
  app.setBusy(true);
  await app.click('switch', second);
  assert.equal(app.semesters.read().activeId, original);
  assert.match(app.content.innerHTML, /wait for the current save/);
  app.setBusy(false);
  await app.click('add');
  await app.submit('  ');
  assert.equal(app.dialog.open, true);
  assert.equal(app.error.hidden, false);
  assert.equal(app.semesters.read().semesters.length, 2);
});


test('restore selects and validates before confirmation, and cancellation keeps existing data', async () => {
  let restores = 0;
  let selections = 0;
  const app = await screen({ async select() {
    selections++;
    return { semesters: 2, async restore() { restores++; } };
  } });
  await app.click('storage-backup');
  assert.match(app.content.innerHTML, /Restore backup/);
  assert.doesNotMatch(app.content.innerHTML, /Portable data folder|Recovery copies/);
  await app.click('restore');
  assert.equal(app.dialog.open, true);
  assert.match(app.body.innerHTML, /data-restore-action="confirm"/);
  await app.body.events.click({ target: { closest: () => ({ dataset: { restoreAction: 'cancel' } }) } });
  assert.equal(app.dialog.open, false);
  assert.equal(restores, 0);
  await app.click('storage-backup');
  await app.click('restore');
  await app.body.events.click({ target: { closest: () => ({ dataset: { restoreAction: 'confirm' } }) } });
  assert.equal(restores, 1);
  assert.equal(selections, 2);
  assert.equal(app.changes.length, 1);
  assert.equal(app.dialog.open, false);
});

test('restore commit failures stay visible and keep the dialog open', async () => {
  const app = await screen({ async select() { return { semesters: 1, async restore() { throw new Error('Storage is full'); } }; } });
  await app.click('storage-backup');
  await app.click('restore');
  await app.body.events.click({ target: { closest: () => ({ dataset: { restoreAction: 'confirm' } }) } });
  assert.equal(app.dialog.open, true);
  assert.match(app.error.textContent, /Storage is full/);
});


test('invalid selection and picker cancellation never show a replacement confirmation', async () => {
  const app = await screen({ async select() { throw new Error('Backup is corrupted. Existing data was not changed.'); } });
  await app.click('storage-backup');
  await app.click('restore');
  assert.equal(app.dialog.open, false);
  assert.match(app.content.innerHTML, /Backup is corrupted/);
  assert.equal(app.changes.length, 0);
  const cancelled = await screen({ async select() { return null; } });
  await cancelled.click('storage-backup');
  await cancelled.click('restore');
  assert.equal(cancelled.dialog.open, false);
  assert.equal(cancelled.changes.length, 0);
});

test('busy views block backup selection and confirmation', async () => {
  let selections = 0;
  let restores = 0;
  const app = await screen({ async select() { selections++; return { semesters: 1, restore() { restores++; } }; } });
  app.setBusy(true);
  await app.click('storage-backup');
  await app.click('restore');
  assert.equal(selections, 0);
  app.setBusy(false);
  await app.click('storage-backup');
  await app.click('restore');
  app.setBusy(true);
  await app.body.events.click({ target: { closest: () => ({ dataset: { restoreAction: 'confirm' } }) } });
  assert.equal(restores, 0);
  assert.equal(app.dialog.open, true);
});


test('a view reload error after commit reports successful restoration with restart instructions', async t => {
  t.mock.method(console, 'error', () => {});
  let committed = false;
  const app = await screen({ async select() { return { semesters: 1, restore() { committed = true; } }; } }, {
    async onChange(id, options) { assert.equal(options.force, true); throw new Error('View failed to mount'); },
  });
  await app.click('storage-backup');
  await app.click('restore');
  await app.body.events.click({ target: { closest: () => ({ dataset: { restoreAction: 'confirm' } }) } });
  assert.equal(committed, true);
  assert.equal(app.dialog.open, false);
  assert.match(app.content.innerHTML, /Data restored successfully. Restart Bunkish/);
  assert.equal(app.error.hidden, true);
});

test('preview settings remain browsable while actions requiring storage are blocked', async () => {
  const semesters = await memoryRepository();
  Object.defineProperty(semesters, 'configured', { get: () => false });
  let selections = 0;
  const app = await screen({ async select() { selections++; } }, { semesters });
  assert.match(app.content.innerHTML, /Add a timetable to select a storage folder/);
  await app.click('semesters');
  assert.match(app.content.innerHTML, /Semester 1/);
  for (const action of ['add', 'options', 'backup', 'restore']) {
    await app.click(action, semesters.read().activeId);
    assert.equal(app.dialog.open, false);
    assert.match(app.content.innerHTML, /select a storage folder before managing saved data/);
  }
  assert.equal(selections, 0);
  assert.equal(semesters.read().semesters.length, 1);
});

test('Select data folder delegates pending-save handling and blocks duplicate picker actions', async () => {
  let complete;
  let opened = 0;
  const app = await screen(null, { onReconnect: () => {
    opened++;
    return new Promise(resolve => { complete = resolve; });
  } });
  await app.click('storage-backup');
  assert.match(app.content.innerHTML, /Select data folder/);
  assert.doesNotMatch(app.content.innerHTML, /Open data folder/);
  app.setBusy(true); // drafts can be dirty; the app flushes them before selection.
  const opening = app.click('storage');
  await app.click('storage');
  assert.equal(opened, 1);
  complete(true);
  await opening;
  assert.match(app.content.innerHTML, /Data folder opened/);
});

test('failed folder selection reports the error and keeps Settings usable', async () => {
  const app = await screen(null, { onReconnect: async () => { throw new Error('Target checksum mismatch'); } });
  const before = app.semesters.read();
  await app.click('storage-backup');
  await app.click('storage');
  assert.match(app.content.innerHTML, /Target checksum mismatch/);
  assert.deepEqual(app.semesters.read(), before);
  await app.click('semesters');
  assert.match(app.content.innerHTML, /Semester 1/);
});

test('resetting Settings after opening a folder clears old restore confirmation state', async () => {
  let restored = 0;
  const app = await screen({ async select() { return { semesters: 1, restore() { restored++; } }; } });
  await app.click('storage-backup');
  await app.click('restore');
  assert.equal(app.dialog.open, true);
  assert.match(app.body.innerHTML, /verified backup/);
  app.reset();
  await app.body.events.click({ target: { closest: () => ({ dataset: { restoreAction: 'confirm' } }) } });
  assert.equal(app.dialog.open, false);
  assert.equal(restored, 0);
});

test('General comes first, uses the supplied icon, and supports Settings and system back', async () => {
  const app = await screen();
  assert.ok(app.content.innerHTML.indexOf('data-settings-action="general"') < app.content.innerHTML.indexOf('data-settings-action="semesters"'));
  assert.match(app.content.innerHTML, /href="#sliders-horizontal"/);
  await app.click('general');
  assert.match(app.content.innerHTML, /Treat unverified as present/);
  assert.match(app.content.innerHTML, /role="switch" aria-checked="true"/);
  assert.doesNotMatch(app.content.innerHTML, /data-settings-action="semesters"/);
  assert.equal(app.handleBack(), true);
  assert.match(app.content.innerHTML, /data-settings-action="semesters"/);
  await app.click('general');
  await app.click('back');
  assert.match(app.content.innerHTML, /data-settings-action="general"/);
});

test('General saves the shared preference, preserves other settings and notifies immediately', async () => {
  const app = await screen();
  await app.semesters.saveSettings({ theme: 'dark' });
  const before = app.semesters.read().semesters;
  await app.click('general');
  await app.click('toggle-unverified');
  assert.deepEqual(app.semesters.read().settings, { theme: 'dark', treatUnverifiedAsPresent: false });
  assert.match(app.content.innerHTML, /aria-checked="false"/);
  assert.equal(app.preferences.at(-1).treatUnverifiedAsPresent, false);
  await app.click('toggle-unverified');
  assert.equal(app.semesters.read().settings.treatUnverifiedAsPresent, true);
  assert.equal(app.preferences.at(-1).treatUnverifiedAsPresent, true);
  assert.deepEqual(app.semesters.read().semesters, before);
});

test('General blocks unsaved or unconfigured storage and reports preference write failures', async () => {
  const app = await screen();
  await app.click('general');
  app.setBusy(true);
  await app.click('toggle-unverified');
  assert.equal(app.semesters.read().settings.treatUnverifiedAsPresent, undefined);
  assert.match(app.content.innerHTML, /wait for the current save/);
  app.setBusy(false);
  app.semesters.patchSettings = async () => { throw new Error('Storage full'); };
  await app.click('toggle-unverified');
  assert.match(app.content.innerHTML, /Storage full/);
  assert.match(app.content.innerHTML, /aria-checked="true"/);
  assert.equal(app.changes.length, 0);
  Object.defineProperty(app.semesters, 'configured', { get: () => false });
  await app.click('toggle-unverified');
  assert.match(app.content.innerHTML, /select a storage folder before managing saved data/);
});

test('rapid toggles stay optimistic through stale completions and serialize durable writes', async () => {
  const backend = memoryBackend();
  const semesters = createSemesterStorage({ backend });
  await semesters.prepare();
  const commit = backend.commit;
  const writes = [];
  let active = 0;
  backend.commit = async next => {
    assert.equal(++active, 1, 'Only one storage transaction runs at a time');
    const hold = deferred();
    writes.push(hold);
    try { await hold.promise; return await commit(next); }
    finally { active--; }
  };
  const app = await screen(null, { semesters });
  await app.click('general');
  const first = app.click('toggle-unverified');
  assert.match(app.content.innerHTML, /aria-checked="false"/);
  assert.equal(app.preferences.at(-1).treatUnverifiedAsPresent, false);
  assert.equal(semesters.read().settings.treatUnverifiedAsPresent, undefined, 'Optimism never changes committed data');
  await until(() => writes.length === 1);
  const second = app.click('toggle-unverified');
  assert.match(app.content.innerHTML, /aria-checked="true"/);
  writes[0].resolve();
  await first;
  await until(() => writes.length === 2);
  assert.equal(semesters.read().settings.treatUnverifiedAsPresent, false);
  assert.match(app.content.innerHTML, /aria-checked="true"/, 'Old completion cannot revert the newer selection');
  const third = app.click('toggle-unverified');
  writes[1].resolve();
  await second;
  await until(() => writes.length === 3);
  assert.equal(semesters.read().settings.treatUnverifiedAsPresent, true);
  assert.match(app.content.innerHTML, /aria-checked="false"/);
  await app.click('back');
  await app.click('semesters');
  assert.match(app.content.innerHTML, /Semester 1/, 'Settings navigation remains usable while saving');
  writes[2].resolve();
  await third;
  assert.equal(app.isBusy(), false);
  assert.doesNotMatch(app.content.innerHTML, /Saving attendance preference/);
  const restarted = createSemesterStorage({ backend: memoryBackend(await backend.snapshot()) });
  await restarted.prepare();
  assert.equal(restarted.read().settings.treatUnverifiedAsPresent, false);
});

test('concurrent settings patches merge against committed state without losing either preference', async () => {
  const backend = memoryBackend();
  const semesters = createSemesterStorage({ backend });
  await semesters.prepare();
  await semesters.saveSettings({ theme: 'dark', automaticallyCheckUpdates: true });
  const hold = deferred();
  const commit = backend.commit;
  let started = false;
  backend.commit = async next => { started = true; await hold.promise; return commit(next); };
  const app = await screen(null, { semesters });
  await app.click('general');
  const first = app.click('toggle-unverified');
  await until(() => started);
  const updates = semesters.patchSettings({ automaticallyCheckUpdates: false });
  const second = app.click('toggle-unverified');
  hold.resolve();
  await Promise.all([first, updates, second]);
  const saved = (await parsePortableFiles(await backend.snapshot())).settings;
  assert.deepEqual(saved, { theme: 'dark', automaticallyCheckUpdates: false, treatUnverifiedAsPresent: true });
  assert.deepEqual(app.readPreferences(), saved);
});

test('a failed latest save verifies authoritative data, reverts calculations and notifies the user', async () => {
  const backend = memoryBackend();
  const semesters = createSemesterStorage({ backend });
  await semesters.prepare();
  const before = await backend.snapshot();
  let checks = 0;
  const snapshot = backend.snapshot;
  backend.snapshot = async () => { checks++; return snapshot(); };
  const hold = deferred();
  let started = false;
  backend.commit = () => { started = true; return hold.promise; };
  const app = await screen(null, { semesters });
  await app.click('general');
  const saving = app.click('toggle-unverified');
  assert.equal(app.preferences.at(-1).treatUnverifiedAsPresent, false);
  await until(() => started);
  hold.reject(new Error('Storage full'));
  await saving;
  assert.equal(checks, 1);
  assert.notEqual(app.preferences.at(-1).treatUnverifiedAsPresent, false);
  assert.match(app.content.innerHTML, /aria-checked="true"/);
  assert.match(app.content.innerHTML, /Could not save an attendance preference.*Storage full/);
  assert.equal(app.isBusy(), false);
  assert.deepEqual(await snapshot(), before);
});

test('a failed stale save cannot revert a newer selection or clear its saving state', async () => {
  const app = await screen();
  const firstSave = deferred();
  const secondSave = deferred();
  let calls = 0;
  app.semesters.patchSettings = () => (++calls === 1 ? firstSave : secondSave).promise;
  await app.click('general');
  const first = app.click('toggle-unverified');
  const second = app.click('toggle-unverified');
  firstSave.reject(new Error('Temporary failure'));
  await first;
  assert.match(app.content.innerHTML, /aria-checked="true"/);
  assert.match(app.content.innerHTML, /Saving attendance preference/);
  assert.match(app.content.innerHTML, /Temporary failure/);
  assert.equal(app.readPreferences().treatUnverifiedAsPresent, true);
  secondSave.resolve();
  await second;
  assert.match(app.content.innerHTML, /aria-checked="true"/);
  assert.equal(app.isBusy(), false);
});

test('reconciliation from a failed save cannot overwrite a selection made during verification', async () => {
  const app = await screen();
  const verifying = deferred();
  const saving = deferred();
  let checks = 0;
  let calls = 0;
  app.semesters.revalidate = () => { checks++; return verifying.promise; };
  app.semesters.patchSettings = () => ++calls === 1 ? Promise.reject(new Error('Storage full')) : saving.promise;
  await app.click('general');
  const first = app.click('toggle-unverified');
  await until(() => checks === 1);
  const second = app.click('toggle-unverified');
  verifying.resolve();
  await first;
  assert.match(app.content.innerHTML, /aria-checked="true"/);
  assert.match(app.content.innerHTML, /Saving attendance preference/);
  saving.resolve();
  await second;
});

test('reset or destruction prevents an old preference completion from updating the new screen', async () => {
  for (const action of ['reset', 'destroy']) {
    const app = await screen();
    const hold = deferred();
    app.semesters.patchSettings = () => hold.promise;
    await app.click('general');
    const saving = app.click('toggle-unverified');
    app[action]();
    const markup = app.content.innerHTML;
    hold.reject(new Error('Old save failure'));
    await saving;
    assert.equal(app.content.innerHTML, markup);
  }
});

test('Storage follows Semesters, contains only the relocated controls, and supports both back actions', async () => {
  const app = await screen();
  const main = app.content.innerHTML;
  assert.ok(main.indexOf('data-settings-action="storage-backup"') > main.indexOf('data-settings-action="semesters"'));
  assert.match(main, /href="#storage-database"/);
  assert.doesNotMatch(main, /data-settings-action="(?:storage|backup|restore|open-folder)"/);
  await app.click('storage-backup');
  assert.match(app.content.innerHTML, /Storage, Backup &amp; Restore/);
  assert.match(app.content.innerHTML, /Data location/);
  assert.match(app.content.innerHTML, /Backup &amp; Restore/);
  for (const action of ['storage', 'backup', 'restore']) {
    assert.match(app.content.innerHTML, new RegExp(`data-settings-action="${action}"`));
  }
  assert.doesNotMatch(app.content.innerHTML, /Open data folder|Rollback|data-settings-action="(?:general|semesters)"/);
  assert.equal(app.handleBack(), true);
  assert.equal(app.content.innerHTML, main);
  assert.equal(app.handleBack(), false);
  await app.click('storage-backup');
  await app.click('back');
  assert.equal(app.content.innerHTML, main);
});

test('Storage renders and refreshes the active SAF location safely without inventing a default path', async () => {
  const app = await screen();
  let location = 'Internal storage / Documents/School & <Bunkish>';
  Object.defineProperty(app.semesters, 'connectionLocation', { get: () => location });
  await app.click('storage-backup');
  assert.match(app.content.innerHTML, /Internal storage \/ Documents\/School &amp; &lt;Bunkish&gt;/);
  location = 'Storage volume 1234-ABCD / Attendance/Bunkish';
  app.refresh();
  assert.match(app.content.innerHTML, /Storage volume 1234-ABCD \/ Attendance\/Bunkish/);
  assert.doesNotMatch(app.content.innerHTML, /School/);
  location = null;
  app.refresh();
  assert.match(app.content.innerHTML, /Folder location unavailable/);
  Object.defineProperty(app.semesters, 'configured', { get: () => false });
  app.refresh();
  assert.match(app.content.innerHTML, /No data folder selected/);
  assert.doesNotMatch(app.content.innerHTML, /Documents\/Bunkish/);
});

test('relocated backup preserves success, cancellation, errors and pending-save protection', async () => {
  const app = await screen();
  let calls = 0;
  let result = {};
  app.semesters.createBackup = async () => { calls++; if (result instanceof Error) throw result; return result; };
  await app.click('storage-backup');
  app.setBusy(true);
  await app.click('backup');
  assert.equal(calls, 0);
  assert.match(app.content.innerHTML, /Wait for pending saves/);
  app.setBusy(false);
  await app.click('backup');
  assert.match(app.content.innerHTML, /Backup saved and verified/);
  result = { cancelled: true };
  await app.click('backup');
  assert.match(app.content.innerHTML, /Backup cancelled/);
  result = new Error('Permission revoked');
  await app.click('backup');
  assert.match(app.content.innerHTML, /Permission revoked/);
  assert.match(app.content.innerHTML, /data-settings-action="restore"/);
  assert.equal(calls, 3);
});

test('unconfirmed connections retain folder selection without an Open folder option', async () => {
  const app = await screen();
  Object.defineProperty(app.semesters, 'connectionUnavailable', { get: () => true });
  app.refresh();
  assert.match(app.content.innerHTML, /Select data folder/);
  assert.doesNotMatch(app.content.innerHTML, /Open data folder|data-settings-action="(?:backup|restore)"/);
});


test('relocated restore validates real portable data and requires a verified native backup before replacement', async () => {
  const { store, disk } = await fixture();
  const before = store.read();
  const originalFiles = structuredClone(disk.folders.A);
  const restoration = createRestoreManager(store, { async select() { return { files: disk.folders.B }; } });
  const app = await screen(restoration, { semesters: store });
  await app.click('storage-backup');
  await app.click('restore');
  assert.deepEqual(store.read(), before);
  disk.backupResult = { cancelled: true };
  const confirm = () => app.body.events.click({ target: { closest: () => ({ dataset: { restoreAction: 'confirm' } }) } });
  await confirm();
  assert.equal(app.dialog.open, true);
  assert.match(app.error.textContent, /Restore cancelled/);
  assert.deepEqual(disk.folders.A, originalFiles);
  disk.backupResult = { verified: false };
  await confirm();
  assert.match(app.error.textContent, /could not be verified/);
  assert.deepEqual(disk.folders.A, originalFiles);
  delete disk.backupResult;
  await confirm();
  assert.equal(app.dialog.open, false);
  assert.equal(store.read().semesters[0].name, 'Other semester');
  assert.deepEqual(await parsePortableFiles(disk.backups.at(-1).files), before);
  assert.equal(disk.reference, 'A');
});
