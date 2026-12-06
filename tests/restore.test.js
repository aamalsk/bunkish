import test from 'node:test';
import assert from 'node:assert/strict';
import { createRestoreManager, createRestoreSource } from '../src/scripts/storage/restore.js';
import { memoryRepository, timetable, backupSource } from './helpers/storage.js';

async function fixture() {
  const source = await memoryRepository();
  await source.stores(source.read().activeId).timetable.save(timetable('Backup'));
  return { source, files: await source.exportPortableFiles(), target: await memoryRepository() };
}

test('folder and wrapped ZIP files validate read-only before explicit replacement', async () => {
  const { source, files, target } = await fixture();
  for (const candidate of [files, Object.fromEntries(Object.entries(files).map(([path, text]) => ['Bunkish/' + path, text]))]) {
    const before = target.read();
    const pending = await createRestoreManager(target, backupSource(candidate)).select();
    assert.deepEqual(target.read(), before);
    await pending.restore();
    const result = target.read();
    assert.deepEqual(result.semesters, source.read().semesters);
    assert.equal(result.activeId, source.read().activeId);
  }
});

test('invalid sources, cancellation and a source read failure never modify active data', async () => {
  const { target } = await fixture();
  const before = target.read();
  await assert.rejects(createRestoreManager(target, backupSource({ 'manifest.json': '{bad' })).select());
  assert.equal(await createRestoreManager(target, { select: async () => ({ cancelled: true }) }).select(), null);
  await assert.rejects(createRestoreManager(target, { select: async () => { throw new Error('Access revoked'); } }).select());
  assert.deepEqual(target.read(), before);
});

test('confirmation binds exact validated data and rejects intervening edits', async () => {
  const { files, target } = await fixture();
  const pending = await target.prepareRestoreFiles(files);
  await target.rename(target.read().activeId, 'Changed');
  await assert.rejects(pending.restore(), /Data changed/);
  const immutable = await target.prepareRestoreFiles(files);
  files['manifest.json'] = '{bad';
  await immutable.restore();
  assert.equal(target.read().semesters[0].timetable.subjects[0].name, 'Backup');
});

test('browser users receive an accurate native-picker limitation', async () => {
  await assert.rejects(createRestoreSource({ platform: 'web' }).select(), /Android/);
});
