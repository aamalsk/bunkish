import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepository, timetable } from './helpers/storage.js';
import { createPortableFiles, parsePortableFiles, digest, json } from '../src/scripts/storage/portable-storage.js';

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
