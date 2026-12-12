import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createFileStorage } from '../src/scripts/storage/file-storage.js';
import { createAndroidStorage } from '../src/scripts/storage/android-storage.js';
import { createPortableFiles, parsePortableFiles, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES, contentBytes } from '../src/scripts/storage/portable-storage.js';

// Read the actual native guard expressions so this simulation catches budget drift.
const nativeRoot = new URL('../android/app/src/main/java/com/bunkish/app/', import.meta.url);
const archiveSource = await readFile(new URL('BackupArchive.java', nativeRoot), 'utf8');
const datasetSource = await readFile(new URL('DatasetStoragePlugin.java', nativeRoot), 'utf8');
const restoreSource = await readFile(new URL('RestoreStoragePlugin.java', nativeRoot), 'utf8');
function nativeBudget(expression) {
  return expression.split('+').reduce((sum, term) => sum + term.split('*').reduce((product, part) => {
    const token = part.trim();
    const value = /^\d+$/.test(token) ? Number(token)
      : nativeBudget(archiveSource.match(new RegExp(`static final int ${token} = ([^;]+);`))[1]);
    return product * value;
  }, 1), 0);
}
// Simulates bounded native enumeration, not Android SAF/provider I/O.
const STORAGE_ENTRIES = nativeBudget(datasetSource.match(/\+\+budget\[1\] > BackupArchive\.([^)]*)\)/)[1]);
const STORAGE_BYTES = nativeBudget(datasetSource.match(/budget\[0\] > BackupArchive\.([^)]*)\)/)[1]);
function entries(files) {
  const paths = new Set();
  for (const path of Object.keys(files)) {
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join('/'));
  }
  return paths.size;
}
function boundedDisk(initial, failAfter = Infinity) {
  const files = { ...initial };
  const snapshots = [];
  let calls = 0;
  function check() {
    assert.ok(entries(files) <= STORAGE_ENTRIES, 'Journal must remain within the native entry budget');
    assert.ok(Object.values(files).reduce((sum, value) => sum + contentBytes(value).length, 0) <= STORAGE_BYTES);
    return { ...files };
  }
  return {
    files, snapshots,
    async read() { return check(); },
    async apply({ checks = {}, writes = {}, removes = [], inventory = false }) {
      if (inventory) {
        check();
        assert.ok(Object.keys(files).every(path => Object.hasOwn(checks, path)));
      }
      for (const [path, value] of Object.entries(checks)) assert.equal(files[path] ?? null, value);
      for (const path of removes) delete files[path];
      Object.assign(files, writes);
      snapshots.push(check());
      if (++calls === failAfter) throw new Error('Simulated lost response');
    },
  };
}
async function maximumDataset() {
  const semesters = Array.from({ length: MAX_FILES - 3 }, (_, i) => ({ id: crypto.randomUUID(), name: `Semester ${i}`,
    tracking: { startedOn: '2026-12-02', endedOn: null }, timetable: null, attendance: null, draft: null, subjectSettings: {} }));
  const files = await createPortableFiles({ datasetId: crypto.randomUUID(), revision: crypto.randomUUID(),
    activeId: semesters[0].id, settings: {}, semesters });
  assert.equal(Object.keys(files).length, MAX_FILES);
  await parsePortableFiles(files);
  return files;
}

test('native portable limits preserve file counts while allowing their directories', () => {
  assert.equal(nativeBudget('MAX_ENTRIES'), MAX_FILES);
  assert.equal(nativeBudget('MAX_FILE_BYTES'), MAX_FILE_BYTES);
  assert.equal(nativeBudget('MAX_TOTAL_BYTES'), MAX_TOTAL_BYTES);
  const folderEntries = nativeBudget(restoreSource.match(/\+\+budget\.entries > BackupArchive\.([^)]*)\)/)[1]);
  assert.ok(folderEntries >= MAX_FILES * 2 - 1, 'A maximum tree and enclosing directory must fit');
  assert.match(restoreSource, /\+\+budget\.files > BackupArchive\.MAX_ENTRIES/);
});

test('maximum disjoint portable datasets commit and recover at every transaction batch boundary', async () => {
  const before = await maximumDataset();
  const next = await maximumDataset();
  const io = boundedDisk(before);
  const storage = createFileStorage(io);
  await storage.load();
  await storage.commit(next);
  assert.deepEqual(io.files, next);
  assert.ok(Math.max(...io.snapshots.map(entries)) > MAX_FILES * 4, 'Reproduces the old native read overflow');
  // All mutation batches: staging, preparation, active replacement, outcome and cleanup.
  for (let boundary = 1; boundary <= io.snapshots.length; boundary++) {
    const interrupted = boundedDisk(before, boundary);
    const saving = createFileStorage(interrupted);
    await saving.load();
    await saving.commit(next).catch(() => {});
    const copy = boundedDisk(interrupted.files); // Only shared files cross installations.
    const recovery = createFileStorage(copy);
    await recovery.recover();
    const expected = boundary < 4 ? before : next;
    assert.deepEqual(copy.files, expected, `batch ${boundary}`);
    await parsePortableFiles(copy.files);
    await recovery.recover();
    assert.deepEqual(await recovery.load(), expected);
  }
  // A half-applied replacement still has both complete staged datasets.
  const prepared = io.snapshots[1];
  const mixed = { ...prepared, ...next };
  const copy = boundedDisk(mixed);
  await createFileStorage(copy).recover();
  assert.deepEqual(copy.files, before);
});

test('transaction entry capacity is rejected before journal creation and permits a smaller retry', async () => {
  // A readable but invalid original can exceed portable limits during an explicit restore.
  const before = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`semesters/${crypto.randomUUID()}/subject-settings.json`, '{}']));
  const next = await maximumDataset();
  assert.ok(entries(before) < STORAGE_ENTRIES);
  const io = boundedDisk(before);
  const storage = createFileStorage(io);
  await storage.load();
  await assert.rejects(storage.commit(next, { originalValid: false }), /transaction.*capacity/i);
  assert.deepEqual(io.snapshots, [], 'Capacity rejection must precede every journal/active mutation');
  assert.deepEqual(io.files, before);
  assert.equal(storage.blocked, false);
  const data = await parsePortableFiles(next);
  data.semesters = [data.semesters[0]];
  const smaller = await createPortableFiles(data);
  await storage.commit(smaller, { originalValid: false });
  assert.deepEqual(io.files, smaller);
});

test('transaction byte and per-file capacity are rejected without creating a journal', async () => {
  const ids = Array.from({ length: 10 }, () => crypto.randomUUID());
  const before = Object.fromEntries(ids.map(id => [`semesters/${id}/subject-settings.json`, ' '.repeat(MAX_FILE_BYTES)]));
  const io = boundedDisk(before);
  const storage = createFileStorage(io);
  await storage.load();
  await assert.rejects(storage.commit({}, { originalValid: false }), /transaction.*capacity/i);
  assert.deepEqual(io.snapshots, []);
  assert.deepEqual(io.files, before);
  assert.equal(storage.blocked, false);
  const empty = boundedDisk({});
  const fresh = createFileStorage(empty);
  await assert.rejects(fresh.commit({ 'app-settings.json': ' '.repeat(MAX_FILE_BYTES + 1) }), /transaction.*capacity/i);
  assert.deepEqual(empty.snapshots, []);
  assert.equal(fresh.blocked, false);
});

test('native directory counts participate in preflight before the Android bridge writes a journal', async () => {
  const next = await maximumDataset();
  let mutations = 0;
  const plugin = {
    async status() { return { connection: 'active' }; },
    // Empty directories are not represented in the returned JSON files.
    async read() { return { files: {}, entries: STORAGE_ENTRIES - 1 }; },
    async apply() { mutations++; throw new Error('A journal write was attempted'); },
  };
  const storage = createAndroidStorage(plugin);
  await storage.load();
  await assert.rejects(storage.commit(next), /transaction.*capacity/i);
  assert.equal(mutations, 0);
});
