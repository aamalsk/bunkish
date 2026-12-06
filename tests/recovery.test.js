import test from 'node:test';
import assert from 'node:assert/strict';
import { openStorage } from '../src/scripts/storage/recovery.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { memoryBackend, memoryRepository, backupSource } from './helpers/storage.js';

function element() {
  return { children: [], events: {}, hidden: false, textContent: '',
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

test('fresh Android setup requires folder selection and then initializes only the chosen tree', async () => {
  const backend = memoryBackend();
  const load = backend.load;
  let selected = false;
  let accepted = 0;
  backend.load = async () => { if (!selected) throw new Error('Select folder'); return load(); };
  backend.select = async () => { selected = true; };
  backend.accept = async () => { accepted++; };
  const storage = createSemesterStorage({ platform: 'android', backend });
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
