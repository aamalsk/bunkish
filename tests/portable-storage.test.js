import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepository, timetable } from './helpers/storage.js';
import { createPortableFiles, parsePortableFiles, digest, json } from '../src/scripts/storage/portable-storage.js';
import { newAttendance } from '../src/scripts/attendance/model.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { memoryBackend } from './helpers/storage.js';

async function files() {
  const store = await memoryRepository();
  await store.stores(store.read().activeId).timetable.save(timetable());
  return store.exportPortableFiles();
}
async function reseal(source, path, value) {
  source[path] = json(value);
  const manifest = JSON.parse(source['manifest.json']);
  manifest.files[path] = { bytes: new TextEncoder().encode(source[path]).length, sha256: await digest(source[path]) };
  source['manifest.json'] = json(manifest);
  return source;
}

test('the format is separated readable JSON and contains no permission or legacy keys', async () => {
  const source = await files();
  assert.ok(source['app-settings.json']);
  assert.ok(source['semesters/index.json']);
  for (const text of Object.values(source)) { JSON.parse(text); assert.match(text, /\n/); }
  assert.doesNotMatch(JSON.stringify(source), /content:\/\/|nativePending|localStorage|bunkish\.timetable|legacy/);
  assert.deepEqual(await createPortableFiles(await parsePortableFiles(source)), source);
});

test('missing, corrupt, oversized, foreign and checksum-mismatched data is rejected', async () => {
  const source = await files();
  const path = Object.keys(source).find(path => path.endsWith('/timetable.json'));
  const missing = { ...source }; delete missing[path];
  for (const bad of [missing, { ...source, [path]: '{bad' }, { ...source, [path]: source[path] + ' ' }, { ...source, 'foreign.json': '{}' }, { ...source, 'manifest.json': '{bad' }]) await assert.rejects(parsePortableFiles(bad));
  const manifest = JSON.parse(source['manifest.json']);
  await assert.rejects(parsePortableFiles({ ...source, 'manifest.json': json({ ...manifest, schemaVersion: 999 }) }), /Unsupported/);
});

test('valid checksums cannot bypass model and exact path validation', async () => {
  const source = await files();
  const path = Object.keys(source).find(path => path.endsWith('/timetable.json'));
  await assert.rejects(parsePortableFiles(await reseal({ ...source }, path, { schemaVersion: 1, subjects: [], days: {} })));
  const index = JSON.parse(source['semesters/index.json']);
  for (const semesters of [[index.semesters[0], index.semesters[0]], [{ id: '../bad', name: 'Bad' }]]) {
    await assert.rejects(parsePortableFiles(await reseal({ ...source }, 'semesters/index.json', { schemaVersion: 1, semesters })));
  }
  const settings = JSON.parse(source['app-settings.json']);
  await assert.rejects(parsePortableFiles(await reseal({ ...source }, 'app-settings.json', { ...settings, activeSemesterId: 'missing' })));
});

test('non-JSON settings are rejected before serialization can silently change them', async () => {
  const store = await memoryRepository();
  const before = store.read();
  for (const invalid of [{ a: NaN }, { a: undefined }, { date: new Date() }, { a: Infinity }, { callback() {} }]) {
    await assert.rejects(async () => store.saveSettings(invalid));
    assert.deepEqual(store.read(), before);
  }
});

test('unavailable integrity APIs produce an actionable error before any save', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
  try { await assert.rejects(digest('data'), /HTTPS or localhost/); }
  finally { Object.defineProperty(globalThis, 'crypto', descriptor); }
});

test('legacy folders derive their tracking start without rewriting attendance or guessing an end', async () => {
  const store = await memoryRepository();
  const id = store.read().activeId;
  await store.stores(id).timetable.save(timetable());
  const attendance = newAttendance('2026-12-02');
  attendance.records['2026-11-25'] = { old: 'verified' };
  await store.stores(id).attendance.save(attendance);
  const source = await store.exportPortableFiles();
  const index = JSON.parse(source['semesters/index.json']);
  delete index.semesters[0].tracking;
  await reseal(source, 'semesters/index.json', index);
  const backend = memoryBackend(source);
  const loaded = createSemesterStorage({ backend });
  await loaded.prepare();
  assert.deepEqual(loaded.read().semesters[0].tracking, { startedOn: '2026-11-25', endedOn: null });
  assert.deepEqual(loaded.read().semesters[0].attendance, attendance);
  assert.deepEqual(await backend.snapshot(), source, 'Opening a legacy folder is read-only');
  await loaded.rename(id, 'Original semester');
  const saved = await backend.snapshot();
  assert.equal(saved[`semesters/${id}/attendance.json`], source[`semesters/${id}/attendance.json`]);
  assert.deepEqual(JSON.parse(saved['semesters/index.json']).semesters[0].tracking, loaded.read().semesters[0].tracking);

  const timetableOnly = await files();
  const oldIndex = JSON.parse(timetableOnly['semesters/index.json']);
  delete oldIndex.semesters[0].tracking;
  await reseal(timetableOnly, 'semesters/index.json', oldIndex);
  assert.equal((await parsePortableFiles(timetableOnly)).semesters[0].tracking.startedOn, '2026-12-04');
});

test('checksummed invalid lifecycle metadata is rejected without accepting a replacement', async () => {
  const source = await files();
  for (const tracking of [null, { startedOn: '2026-12-09', endedOn: '2026-12-01' }, { startedOn: 'invalid', endedOn: null }]) {
    const index = JSON.parse(source['semesters/index.json']);
    index.semesters[0].tracking = tracking;
    await assert.rejects(parsePortableFiles(await reseal({ ...source }, 'semesters/index.json', index)));
  }
});
