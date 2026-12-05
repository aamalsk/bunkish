import test from 'node:test';
import assert from 'node:assert/strict';
import { newTimetable, defaultClasses } from '../src/scripts/timetable/model.js';
import { newAttendance } from '../src/scripts/attendance/model.js';
import { createPortableFiles, parsePortableFiles } from '../src/scripts/storage/portable-storage.js';

const id = '12345678-1234-1234-1234-123456789abc';
const id2 = 'abcdefab-1234-1234-1234-123456789abc';

function snapshot() {
  const timetable = newTimetable();
  timetable.subjects = [{ id: 'subject-1', name: 'Economics', icon: 'chart' }];
  timetable.days.Monday = defaultClasses(timetable.subjects);
  return {
    schemaVersion: 1,
    activeId: id,
    semesters: [{
      id,
      name: 'Term 1',
      legacy: false,
      subjectSettings: { [id]: { color: 'blue' } },
      values: {
        'bunkish.timetable.saved.v1': JSON.stringify(timetable),
        'bunkish.timetable.draft.v1': JSON.stringify({ data: timetable }),
        'bunkish.attendance.v1': JSON.stringify(newAttendance('2026-01-01')),
        'custom.value': 'preserved',
      },
    }],
  };
}

test('portable export splits data into files and restores it', () => {
  const files = createPortableFiles(snapshot());
  assert.ok(files['manifest.json']);
  assert.ok(files[`semesters/${id}/timetable.json`]);
  assert.ok(files[`semesters/${id}/attendance.json`]);
  assert.ok(files[`semesters/${id}/draft.json`]);
  assert.ok(files[`semesters/${id}/subject-settings.json`]);
  assert.ok(files[`semesters/${id}/extra-data.json`]);
  const restored = parsePortableFiles(files);
  assert.equal(restored.activeId, id);
  assert.equal(restored.semesters[0].name, 'Term 1');
  assert.equal(restored.semesters[0].values['custom.value'], 'preserved');
  assert.deepEqual(restored.semesters[0].subjectSettings, { [id]: { color: 'blue' } });
});

test('portable import rejects missing, corrupted, and incompatible files without changing data', () => {
  const files = createPortableFiles(snapshot());
  const missing = { ...files };
  delete missing[`semesters/${id}/attendance.json`];
  assert.throws(() => parsePortableFiles(missing), /missing/);

  const corrupted = { ...files, 'manifest.json': '{bad' };
  assert.throws(() => parsePortableFiles(corrupted), /invalid JSON/);

  const incompatible = { ...files, 'manifest.json': JSON.stringify({ ...JSON.parse(files['manifest.json']), schemaVersion: 2 }) };
  assert.throws(() => parsePortableFiles(incompatible), /not supported/);
});

test('portable import rejects duplicate semester ids and invalid active semester', () => {
  const files = createPortableFiles(snapshot());
  const manifest = JSON.parse(files['manifest.json']);
  const duplicated = { ...files, 'manifest.json': JSON.stringify({ ...manifest, semesters: [manifest.semesters[0], manifest.semesters[0]] }) };
  assert.throws(() => parsePortableFiles(duplicated), /invalid semester metadata/);
  const invalidActive = { ...files, 'manifest.json': JSON.stringify({ ...manifest, activeSemesterId: id2 }) };
  assert.throws(() => parsePortableFiles(invalidActive), /active semester/);
});
