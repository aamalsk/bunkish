import test from 'node:test';
import assert from 'node:assert/strict';
import { setupStorageRecovery } from '../src/scripts/storage/recovery.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { createSnapshot } from './helpers/snapshots.js';
import { memoryStorage, timetable, backupSource } from './helpers/storage.js';

function element() {
  return { children: [], events: {}, textContent: '',
    append(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, callback) { this.events[name] = callback; } };
}

test('startup recovery controls can restore from a selected folder without a readable current database', async () => {
  const local = memoryStorage();
  const store = createSemesterStorage({ local, platform: 'web' });
  await store.stores(store.read().activeId).timetable.save(timetable('Recovered'));
  const snapshot = await createSnapshot(await store.exportPortableFiles());
  const source = backupSource(snapshot.files);
  local.setItem('bunkish.semesters.v1', '{broken');
  const shell = element();
  const status = element();
  let reloads = 0;
  let confirmed = false;
  const root = { createElement: element, querySelector: () => shell, defaultView: { confirm: () => confirmed } };
  setupStorageRecovery(root, status, { local, source, reload: () => reloads++ });
  const button = shell.children[0].children[1];
  await button.events.click();
  assert.equal(reloads, 0);
  assert.equal(local.getItem('bunkish.semesters.v1'), '{broken');
  confirmed = true;
  await button.events.click();
  assert.equal(reloads, 1);
  const restored = createSemesterStorage({ local, platform: 'web' });
  assert.equal((await restored.stores(restored.read().activeId).timetable.read()).data.subjects[0].name, 'Recovered');
  assert.deepEqual((await source.select()).files, snapshot.files);
});


test('startup restoration validates before asking to replace data and preserves invalid originals', async () => {
  const local = memoryStorage();
  local.setItem('bunkish.semesters.v1', '{broken');
  const shell = element();
  const status = element();
  let confirmations = 0;
  const root = { createElement: element, querySelector: () => shell, defaultView: {
    confirm() { confirmations++; return true; },
  } };
  setupStorageRecovery(root, status, { local, source: backupSource({ 'manifest.json': '{invalid' }),
    reload() { assert.fail('Invalid imports must never reload'); } });
  await shell.children[0].children[1].events.click();
  assert.equal(confirmations, 0);
  assert.equal(local.getItem('bunkish.semesters.v1'), '{broken');
  assert.match(status.textContent, /invalid JSON/);
});
