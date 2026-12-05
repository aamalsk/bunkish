import assert from 'node:assert/strict';
import test from 'node:test';
import { setupSettings } from '../src/scripts/settings/controller.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';

function element() {
  return { events: {}, innerHTML: '', textContent: '', hidden: true, open: false,
    addEventListener(name, handler) { this.events[name] = handler; },
    querySelectorAll() { return []; },
    showModal() { this.open = true; }, close() { this.open = false; }, focus() {} };
}
function screen(portable = null) {
  const local = new Map();
  const semesters = createSemesterStorage({ platform: 'web', local: {
    getItem: key => local.get(key) ?? null, setItem: (key, value) => local.set(key, value),
    removeItem: key => local.delete(key),
  } });
  const content = element();
  const dialog = element();
  const body = element();
  const error = element();
  const title = element();
  const close = element();
  const view = element();
  let busy = false;
  const changes = [];
  content.querySelector = () => element();
  view.querySelector = selector => ({ '[data-settings-content]': content, '[data-settings-dialog]': dialog })[selector];
  dialog.querySelector = selector => ({ '[data-dialog-content]': body, '[data-dialog-error]': error,
    '[data-close-dialog]': close, h2: title })[selector];
  const controller = setupSettings({ querySelector: () => view, defaultView: {
    FormData: class { constructor(form) { this.form = form; } get() { return this.form.name; } },
  } }, semesters, { portable, onChange: async id => changes.push(id), isBusy: () => busy });
  return {
    ...controller, semesters, content, dialog, body, error, changes,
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
  const app = screen();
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
  const app = screen();
  const original = app.semesters.read().activeId;
  await app.click('semesters');
  await app.click('options', original);
  await app.modal('confirm-delete', original);
  assert.equal(app.semesters.read().semesters.length, 1);
  assert.match(app.body.innerHTML, /attendance records/);
  assert.match(app.body.innerHTML, /recovery copy/);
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
  const app = screen();
  const original = app.semesters.read().activeId;
  const second = app.semesters.create('Second');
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


test('portable restore and cancel buttons reach their handlers without semester attributes', async () => {
  let restores = 0;
  const portable = {
    status: () => ({}),
    async restore() { restores++; return { activeId: 'restored-semester' }; },
  };
  const app = screen(portable);
  await app.click('portable-restore');
  assert.equal(app.dialog.open, true);
  assert.match(app.body.innerHTML, /data-portable-action="restore"/);
  await app.body.events.click({ target: { closest: () => ({ dataset: { portableAction: 'cancel' } }) } });
  assert.equal(app.dialog.open, false);
  assert.equal(restores, 0);
  await app.click('portable-restore');
  await app.body.events.click({ target: { closest: () => ({ dataset: { portableAction: 'restore' } }) } });
  assert.equal(restores, 1);
  assert.ok(app.changes.includes('restored-semester'));
  assert.equal(app.dialog.open, false);
});

test('portable restore failures stay visible and keep the dialog open', async () => {
  const app = screen({ status: () => ({}), async restore() { throw new Error('Snapshot is damaged'); } });
  await app.click('portable-restore');
  await app.body.events.click({ target: { closest: () => ({ dataset: { portableAction: 'restore' } }) } });
  assert.equal(app.dialog.open, true);
  assert.match(app.error.textContent, /Snapshot is damaged/);
});
