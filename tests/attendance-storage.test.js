import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepository } from './helpers/storage.js';
import { newAttendance, markClassAttendance } from '../src/scripts/attendance/model.js';

test('attendance save/read/clear persists all statuses without altering calculations', async () => {
  const repository = await memoryRepository();
  const storage = repository.stores(repository.read().activeId).attendance;
  let data = newAttendance('2026-12-02');
  for (const status of ['verified', 'absent', 'cancelled', 'unverified']) {
    data = markClassAttendance(data, '2026-12-02', 'class', status);
    await storage.save(data);
    assert.deepEqual((await storage.read()).data, data);
  }
  await storage.clear();
  assert.equal((await storage.read()).data, null);
});
