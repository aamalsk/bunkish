import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepository, timetable } from './helpers/storage.js';

test('timetable save and draft removal share one commit', async () => {
  const repository = await memoryRepository();
  const storage = repository.stores(repository.read().activeId).timetable;
  const data = timetable();
  await storage.writeDraft({ data, stage: 'review', day: 'Monday', initializedSchedule: true, baseSavedAt: null });
  await storage.save(data);
  assert.equal(storage.readDraft(), null);
  assert.deepEqual((await storage.read()).data, data);
  await assert.rejects(storage.save({ schemaVersion: 999 }));
  assert.deepEqual((await storage.read()).data, data);
});
