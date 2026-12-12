import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepository, timetable, backupSource } from './helpers/storage.js';
import { createPortableFiles, parsePortableFiles, digest, json } from '../src/scripts/storage/portable-storage.js';
import { newAttendance, captureAttendanceHistory, computeSemesterStats, computeSubjectStats, parseIsoDate } from '../src/scripts/attendance/model.js';
import { renderManagement } from '../src/scripts/attendance/management-render.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { memoryBackend } from './helpers/storage.js';
import { ICONS } from '../src/scripts/timetable/model.js';
import { createRestoreManager } from '../src/scripts/storage/restore.js';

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

function historicalAttendance(icon = 'sigma') {
  const attendance = newAttendance('2026-12-02');
  // Frozen subjects need not exist in the current timetable.
  const subject = { id: 'retired-subject', name: 'Archived <Math> & "Logic"', icon };
  attendance.history = { '2026-12-02': [{
    entry: { id: 'elapsed-old', subjectId: subject.id, start: '09:00', end: '10:00' }, subject,
  }] };
  attendance.historyPending = { '2026-12-02': [{
    entry: { id: 'upcoming-old', subjectId: subject.id, start: '13:00', end: '14:00' }, subject: { ...subject },
  }] };
  attendance.records['2026-12-02'] = { 'elapsed-old': 'absent' };
  return attendance;
}

test('portable history preserves all supported icons and retired subjects without a format migration', async () => {
  const store = await memoryRepository();
  const scoped = store.stores(store.read().activeId);
  await scoped.timetable.save(timetable());
  for (const icon of ICONS) {
    const attendance = historicalAttendance(icon);
    await scoped.attendance.save(attendance);
    const source = await store.exportPortableFiles();
    const parsed = await parsePortableFiles(source);
    assert.deepEqual(parsed.semesters[0].attendance, attendance);
    assert.deepEqual(await createPortableFiles(parsed), source, 'Existing valid JSON must round-trip byte-for-byte');
    const backend = memoryBackend(source);
    const reopened = createSemesterStorage({ backend });
    await reopened.prepare();
    assert.deepEqual(reopened.read().semesters[0].attendance, attendance);
    assert.deepEqual(await backend.snapshot(), source, 'Opening valid history must not rewrite data');
  }
});

test('checksummed unsupported historical icons are rejected before restore can replace active data', async t => {
  const source = await memoryRepository();
  const sourceId = source.read().activeId;
  const attendance = historicalAttendance();
  await source.stores(sourceId).attendance.save(attendance);
  const valid = await source.exportPortableFiles();
  const backend = memoryBackend();
  const target = createSemesterStorage({ backend });
  await target.prepare();
  const before = target.read();
  const beforeFiles = await backend.snapshot();
  for (const field of ['history', 'historyPending']) {
    await t.test(field, async () => {
      // Inert unsupported names/metacharacters only; no executable markup.
      for (const icon of ['unknown-icon', `sigma" & < > '`]) {
        const invalid = structuredClone(attendance);
        invalid[field]['2026-12-02'][0].subject.icon = icon;
        const candidate = await reseal({ ...valid }, `semesters/${sourceId}/attendance.json`, invalid);
        const original = structuredClone(candidate);
        await assert.rejects(parsePortableFiles(candidate), /Invalid historical class/);
        await assert.rejects(createRestoreManager(target, backupSource(candidate)).select(), /Invalid historical class/);
        assert.deepEqual(target.read(), before);
        assert.deepEqual(await backend.snapshot(), beforeFiles);
        assert.deepEqual(candidate, original, 'Invalid source bytes must not be sanitized or discarded');
      }
    });
  }
});

test('checksummed historical time arrays are rejected without replacing usable data', async t => {
  const source = await memoryRepository();
  const id = source.read().activeId;
  await source.stores(id).attendance.save(historicalAttendance());
  const valid = await source.exportPortableFiles();
  const backend = memoryBackend(valid);
  const target = createSemesterStorage({ backend });
  await target.prepare();
  const before = target.read();
  for (const field of ['history', 'historyPending']) {
    for (const time of ['start', 'end']) {
      await t.test(`${field}.${time}`, async () => {
        const invalid = historicalAttendance();
        const entry = invalid[field]['2026-12-02'][0].entry;
        entry[time] = [entry[time]];
        const candidate = await reseal({ ...valid }, `semesters/${id}/attendance.json`, invalid);
        const original = structuredClone(candidate);
        await assert.rejects(parsePortableFiles(candidate), /Invalid historical class/);
        await assert.rejects(createRestoreManager(target, backupSource(candidate)).select(), /Invalid historical class/);
        assert.deepEqual(target.read(), before);
        assert.deepEqual(await backend.snapshot(), valid);
        assert.deepEqual(candidate, original);
      });
    }
  }
});

test('valid historical boundary times survive portable reopening, rendering and pending capture', async () => {
  const source = await memoryRepository();
  const id = source.read().activeId;
  const attendance = historicalAttendance();
  Object.assign(attendance.history['2026-12-02'][0].entry, { start: '00:00', end: '00:01' });
  Object.assign(attendance.historyPending['2026-12-02'][0].entry, { start: '23:58', end: '23:59' });
  await source.stores(id).attendance.save(attendance);
  const files = await source.exportPortableFiles();
  const parsed = await parsePortableFiles(files);
  assert.deepEqual(parsed.semesters[0].attendance, attendance);
  assert.deepEqual(await createPortableFiles(parsed), files);
  assert.doesNotThrow(() => renderManagement(attendance, '2026-12-02'));
  const completed = captureAttendanceHistory(null, attendance, new Date(2026, 11, 3, 8));
  assert.equal(completed.history['2026-12-02'].length, 2);
  assert.equal(computeSemesterStats(null, completed, new Date(2026, 11, 3, 8)).totalDays, 1);
});

test('early-year datasets preserve tracking, history and totals through portable and legacy reopening', async t => {
  for (const [start, end] of [['0100-01-01', '0100-01-03'], ['0999-12-30', '1000-01-02']]) {
    await t.test(start, async () => {
      const source = await memoryRepository();
      const data = source.read();
      const item = data.semesters[0];
      const first = parseIsoDate(start);
      first.setHours(8);
      const now = parseIsoDate(end);
      now.setHours(16);
      item.tracking = { startedOn: start, endedOn: end };
      item.timetable = timetable();
      item.timetable.savedAt = first.toISOString();
      for (const day of Object.keys(item.timetable.days)) item.timetable.days[day] = [{ id: `class-${day}`, subjectId: 'subject-1', start: '09:00', end: '10:00' }];
      item.attendance = newAttendance(start);
      const initial = await createPortableFiles(data);
      const backend = memoryBackend(initial);
      const loaded = createSemesterStorage({ backend, now: () => now });
      await loaded.prepare();
      assert.deepEqual(await backend.snapshot(), initial);
      const captured = captureAttendanceHistory(item.timetable, item.attendance, now, item.tracking);
      assert.ok(Object.keys(captured.history).length >= 3, 'Early dates must not silently truncate capture');
      const stats = computeSubjectStats(item.timetable, captured, 'subject-1', now, item.tracking);
      assert.ok(stats.total >= 2);
      await loaded.stores(item.id).attendance.save(captured);
      const files = await backend.snapshot();
      const parsed = await parsePortableFiles(files);
      assert.deepEqual(parsed.semesters[0].attendance, captured);
      assert.deepEqual(await createPortableFiles(parsed), files);
      assert.deepEqual(computeSubjectStats(item.timetable, parsed.semesters[0].attendance, 'subject-1', now, item.tracking), stats);
      const index = JSON.parse(files['semesters/index.json']);
      delete index.semesters[0].tracking;
      const legacy = await reseal({ ...files }, 'semesters/index.json', index);
      const legacyBackend = memoryBackend(legacy);
      const reopened = createSemesterStorage({ backend: legacyBackend, now: () => now });
      await reopened.prepare();
      const restored = reopened.read().semesters[0];
      assert.deepEqual(restored.tracking, { startedOn: start, endedOn: null });
      assert.deepEqual(restored.attendance, captured);
      assert.deepEqual(await legacyBackend.snapshot(), legacy, 'Legacy opening must not migrate historical data');
    });
  }
});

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
