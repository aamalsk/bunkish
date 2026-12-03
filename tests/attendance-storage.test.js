import assert from 'node:assert/strict';
import test from 'node:test';
import { createAttendanceStorage } from '../src/scripts/storage/attendance-storage.js';
import { ATTENDANCE_SCHEMA_VERSION, markClassAttendance, newAttendance } from '../src/scripts/attendance/model.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, value),
    removeItem: key => map.delete(key),
  };
}

test('attendance storage exposes async read/save/clear with versioned JSON schema', async () => {
  const local = memoryStorage();
  const storage = createAttendanceStorage({ local });

  assert.deepEqual(await storage.read(), { connected: true, data: null });

  const now = new Date(2026, 11, 2, 10, 30);
  const data = markClassAttendance(newAttendance('2026-12-02'), '2026-12-02', 'class-1', 'verified', now);
  await storage.save(data);

  const raw = JSON.parse(local.getItem('bunkish.attendance.v1'));
  assert.equal(raw.schemaVersion, ATTENDANCE_SCHEMA_VERSION);
  assert.equal(raw.records['2026-12-02']['class-1'], 'verified');

  const restored = await storage.read();
  assert.deepEqual(restored, { connected: true, data });

  await storage.clear();
  assert.deepEqual(await storage.read(), { connected: true, data: null });
});
