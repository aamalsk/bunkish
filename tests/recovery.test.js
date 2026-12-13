import test from 'node:test';
import assert from 'node:assert/strict';
import { openStorage } from '../src/scripts/storage/recovery.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { memoryBackend, memoryRepository, backupSource } from './helpers/storage.js';

function element() {
  return { children: [], events: {}, attributes: {}, hidden: false, textContent: '',
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } },
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
    addEventListener(name, callback) { this.events[name] = callback; } };
}
async function screen(storage, options = {}) {
  const shell = element();
  const status = element();
  const view = element();
  shell.append(status, view);
  const root = { querySelector: () => shell, createElement: element, defaultView: { confirm: () => true } };
  let opened = false;
  const ready = openStorage(root, status, storage, options).then(() => { opened = true; });
  await new Promise(resolve => setImmediate(resolve));
  return { shell, status, view, ready, get opened() { return opened; },
    async click(text) { const button = shell.children.at(-1).children.find(child => child.textContent === text); await button.events.click(); } };
}

test('explicit Android storage setup initializes only the chosen tree', async () => {
  const backend = memoryBackend();
  const load = backend.load;
  let selected = false;
  let accepted = 0;
  backend.load = async () => { if (!selected) throw new Error('Select folder'); return load(); };
  backend.select = async () => { selected = true; };
  backend.accept = async () => { accepted++; };
  const storage = createSemesterStorage({ backend });
  const app = await screen(storage);
  assert.equal(app.opened, false);
  assert.equal(app.view.hidden, true);
  assert.deepEqual(await load(), {});
  await app.click('Select storage folder');
  await app.ready;
  assert.equal(app.view.hidden, false);
  assert.ok((await load())['manifest.json']);
  assert.equal(accepted, 1);
});

test('fresh Android launch opens preview without reading or writing a dataset', async () => {
  const backend = memoryBackend();
  backend.isConfigured = async () => false;
  backend.load = async () => { throw new Error('Preview must not read a folder'); };
  backend.commit = async () => { throw new Error('Preview must not write a folder'); };
  const storage = createSemesterStorage({ backend });
  const app = await screen(storage, { allowUnconfigured: true });
  await app.ready;
  assert.equal(app.opened, true);
  assert.equal(app.view.hidden, false);
  assert.equal(storage.configured, false);
  assert.equal((await storage.stores(storage.read().activeId).timetable.read()).data, null);
});

test('deferred folder setup explains privacy and location, and can return to preview', async () => {
  const backend = memoryBackend();
  backend.isConfigured = async () => false;
  backend.select = async () => ({ cancelled: true });
  const storage = createSemesterStorage({ backend });
  await storage.prepare({ allowUnconfigured: true });
  const before = storage.read();
  const app = await screen(storage, { prompt: true, cancellable: true });
  const copy = app.shell.children.at(-1).children.map(child => child.textContent).join(' ');
  const buttons = app.shell.children.at(-1).children.filter(child => child.events.click && !child.hidden);
  assert.deepEqual(buttons.map(button => button.textContent), ['Select storage folder', 'Not now']);
  assert.match(copy, /Your data stays on your device\. Nothing is transmitted externally\./);
  assert.match(copy, /Documents\/Bunkish is recommended for consistency, but any supported folder can be selected/);
  await app.click('Select storage folder');
  assert.equal(app.opened, false);
  await app.click('Not now');
  await app.ready;
  assert.equal(app.view.hidden, false);
  assert.equal(storage.configured, false);
  assert.deepEqual(storage.read(), before);
  assert.deepEqual(await backend.snapshot(), {});
});

test('configured but inaccessible Android storage still requires recovery at launch', async () => {
  const backend = memoryBackend();
  backend.isConfigured = async () => true;
  backend.load = async () => { throw new Error('Access revoked'); };
  const storage = createSemesterStorage({ backend });
  const app = await screen(storage, { allowUnconfigured: true });
  assert.equal(app.opened, false);
  assert.match(app.status.textContent, /Access revoked/);
  assert.throws(() => storage.read(), /Connect a valid storage folder/);
});

test('recovery conflicts stay visible and keep the recovery screen open for repeated attempts', async () => {
  const message = 'Recovery conflict: manifest.json changed outside Bunkish. Keep the folder and its transaction files. Close other editors before reconnecting and retrying.';
  let attempts = 0;
  const storage = {
    async prepare() { throw new Error('Interrupted transaction'); },
    async recover() { attempts++; throw Object.assign(new Error(message), { code: 'RECOVERY_CONFLICT' }); },
  };
  const app = await screen(storage);
  for (let attempt = 1; attempt <= 2; attempt++) {
    await app.click('Recover interrupted operation');
    assert.equal(attempts, attempt);
    assert.equal(app.opened, false);
    assert.equal(app.view.hidden, true);
    assert.equal(app.status.textContent, message);
    assert.ok(app.shell.children.at(-1).children.some(child => child.textContent === message));
  }
});

test('back can cancel deferred setup but cannot dismiss an active folder operation', async () => {
  let state;
  let complete;
  const storage = { connect: () => new Promise(resolve => { complete = resolve; }) };
  const app = await screen(storage, { prompt: true, cancellable: true, onStateChange: value => { state = value; } });
  const picking = app.click('Select storage folder');
  state.cancel();
  assert.equal(app.opened, false);
  complete(false);
  await picking;
  state.cancel();
  await app.ready;
  assert.equal(state, null);
  assert.equal(app.view.hidden, false);
});

test('corrupt storage is preserved until a validated restore is confirmed', async () => {
  const backend = memoryBackend({ 'manifest.json': '{broken' });
  const storage = createSemesterStorage({ backend });
  const source = await memoryRepository();
  const app = await screen(storage, { source: backupSource(await source.exportPortableFiles()) });
  assert.match(app.status.textContent, /invalid JSON/);
  assert.deepEqual(await backend.snapshot(), { 'manifest.json': '{broken' });
  await app.click('Restore from folder or ZIP file');
  await app.ready;
  assert.equal(storage.read().semesters.length, 1);
});

test('a cancelled folder picker keeps setup blocked', async () => {
  const backend = memoryBackend();
  backend.load = async () => { throw new Error('Access revoked'); };
  backend.select = async () => ({ cancelled: true });
  const app = await screen(createSemesterStorage({ backend }));
  await app.click('Select storage folder');
  assert.equal(app.opened, false);
  assert.equal(app.view.hidden, true);
});

test('failed candidate selection in an in-app prompt never enables active-folder recovery actions', async () => {
  const storage = await memoryRepository();
  let recoveries = 0;
  storage.connect = async () => { throw new Error('Folder B is corrupt; Folder A remains connected'); };
  storage.recover = async () => { recoveries++; };
  const before = storage.read();
  const app = await screen(storage, { prompt: true, cancellable: true });
  await app.click('Select storage folder');
  const panel = app.shell.children.at(-1);
  for (const text of ['Retry folder access', 'Recover interrupted operation', 'Restore from folder or ZIP file']) {
    const action = panel.children.find(child => child.textContent === text);
    assert.ok(!action || action.hidden, `${text} must not target Folder A after B failed`);
  }
  await app.click('Not now');
  await app.ready;
  assert.equal(recoveries, 0);
  assert.deepEqual(storage.read(), before);
});

test('failed connected-folder retry and recovery preserve mounted data and block writes until reconnection', async () => {
  for (const method of ['reload', 'recover']) {
    const backend = memoryBackend();
    backend.recover = async () => {};
    const storage = createSemesterStorage({ backend });
    await storage.prepare();
    const before = storage.read();
    const load = backend.load;
    backend.load = async () => { throw new Error('Connected folder unavailable'); };
    await assert.rejects(storage[method](), /unavailable/);
    assert.throws(() => storage.read(), /unavailable/);
    assert.equal(storage.connectionUnavailable, true);
    await assert.rejects(storage.rename(before.activeId, 'Wrong'), /unavailable/);
    backend.load = load;
    await storage.reload();
    assert.deepEqual(storage.read(), before);
  }
});

test('hidden recovery handlers cannot act on the old dataset after any candidate selection attempt', async () => {
  const storage = await memoryRepository();
  let calls = 0;
  storage.connect = async () => { throw new Error('Invalid B'); };
  storage.reload = storage.recover = async () => { calls++; };
  const app = await screen(storage, { prompt: true, cancellable: true });
  await app.click('Recovery for connected folder');
  await app.click('Select storage folder');
  await app.click('Recover interrupted operation');
  await app.click('Retry folder access');
  assert.equal(calls, 0);
  await app.click('Not now');
  await app.ready;
  assert.ok(storage.read().semesters.length);
});


const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function until(condition) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail('Storage setup did not reach the expected phase');
}
const progressOf = panel => panel.children.find(child => child.attributes.role === 'progressbar');
const noticeOf = panel => panel.children.find(child => child.attributes.role === 'status');

test('setup shows indeterminate feedback before the picker returns and waits for commit and folder acceptance', async () => {
  const picker = deferred();
  const saving = deferred();
  const accepting = deferred();
  const backend = memoryBackend();
  const commit = backend.commit;
  let selections = 0;
  let writes = 0;
  let accepts = 0;
  backend.select = async () => { selections++; await picker.promise; return {}; };
  backend.commit = async files => { writes++; await saving.promise; return commit(files); };
  backend.accept = async () => { accepts++; await accepting.promise; };
  const storage = createSemesterStorage({ backend });
  const app = await screen(storage, { prompt: true });
  const panel = app.shell.children.at(-1);
  const progress = progressOf(panel);
  assert.equal(progress.hidden, true);
  const opening = app.click('Select storage folder');
  assert.equal(progress.hidden, false, 'Feedback is ready before returning from Android');
  assert.equal(panel.children[0].textContent, 'Preparing your storage');
  assert.equal(noticeOf(panel).textContent, 'Setting up your data folder and checking files…');
  assert.equal(progress.attributes['aria-label'], 'Preparing your storage');
  assert.equal(progress.attributes['aria-valuenow'], undefined, 'Progress makes no percentage claim');
  assert.equal(panel.children[1].hidden, true);
  await app.click('Select storage folder');
  await until(() => selections === 1);
  assert.equal(selections, 1);
  picker.resolve();
  await until(() => writes === 1);
  assert.equal(progress.hidden, false);
  assert.equal(app.opened, false);
  assert.equal(app.view.hidden, true);
  saving.resolve();
  await until(() => accepts === 1);
  assert.equal(storage.configured, false);
  assert.equal(progress.hidden, false);
  assert.equal(app.opened, false, 'Writing files alone does not release the home page');
  accepting.resolve();
  await opening;
  await app.ready;
  assert.equal(storage.configured, true);
  assert.equal(app.view.hidden, false);
  assert.equal(progress.hidden, true);
  assert.equal(noticeOf(panel).textContent, '');
  assert.equal(app.shell.children.includes(panel), false);
});

test('picker cancellation clears feedback and restores the setup message and controls', async () => {
  const storage = { connect: async () => false };
  const app = await screen(storage, { prompt: true, cancellable: true });
  const panel = app.shell.children.at(-1);
  const notice = noticeOf(panel);
  notice.textContent = 'Previous setup message';
  await app.click('Select storage folder');
  assert.equal(app.opened, false);
  assert.equal(progressOf(panel).hidden, true);
  assert.equal(notice.textContent, 'Previous setup message');
  assert.equal(panel.children[0].textContent, 'Choose your Bunkish folder');
  assert.equal(panel.children[1].hidden, false);
  assert.equal(panel.children.find(child => child.textContent === 'Select storage folder').disabled, false);
  await app.click('Not now');
  await app.ready;
  assert.equal(app.view.hidden, false);
});

test('failed folder acceptance clears feedback without hiding the error and permits retry', async () => {
  const backend = memoryBackend();
  backend.select = async () => ({});
  let accepts = 0;
  backend.accept = async () => { if (++accepts === 1) throw new Error('Could not retain folder access'); };
  const app = await screen(createSemesterStorage({ backend }), { prompt: true });
  const panel = app.shell.children.at(-1);
  await app.click('Select storage folder');
  assert.equal(app.opened, false);
  assert.equal(app.view.hidden, true);
  assert.equal(progressOf(panel).hidden, true);
  assert.match(noticeOf(panel).textContent, /Could not retain folder access.*Existing files were preserved/);
  assert.equal(panel.children[0].textContent, 'Choose your Bunkish folder');
  await app.click('Select storage folder');
  await app.ready;
  assert.equal(accepts, 2);
  assert.equal(progressOf(panel).hidden, true);
  assert.equal(app.view.hidden, false);
});

test('retrying folder access uses the same feedback and preserves recovery after failure', async () => {
  const retry = deferred();
  const storage = {
    async prepare() { throw new Error('Access revoked'); },
    async reload() { await retry.promise; throw new Error('Folder still unavailable'); },
  };
  const app = await screen(storage);
  const panel = app.shell.children.at(-1);
  const retrying = app.click('Retry folder access');
  assert.equal(progressOf(panel).hidden, false);
  retry.resolve();
  await retrying;
  assert.equal(progressOf(panel).hidden, true);
  assert.match(noticeOf(panel).textContent, /Folder still unavailable/);
  assert.equal(app.view.hidden, true);
  assert.equal(panel.children.find(child => child.textContent === 'Recover interrupted operation').hidden, false);
});
