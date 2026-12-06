import test from 'node:test';
import assert from 'node:assert/strict';
import { createRestoreManager, createRestoreSource } from '../src/scripts/storage/restore.js';
import { memoryRepository, memoryBackend, timetable, backupSource } from './helpers/storage.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';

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
    await pending.restore({ confirmed: true });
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
  await assert.rejects(pending.restore({ confirmed: true }), /Data changed/);
  const immutable = await target.prepareRestoreFiles(files);
  files['manifest.json'] = '{bad';
  await immutable.restore({ confirmed: true });
  assert.equal(target.read().semesters[0].timetable.subjects[0].name, 'Backup');
});

test('browser users receive an accurate native-picker limitation', async () => {
  await assert.rejects(createRestoreSource({ platform: 'web' }).select(), /Android/);
});

test('replacement requires explicit confirmation and a verified backup of the exact original files', async () => {
  const { files, source } = await fixture();
  const backend = memoryBackend();
  const target = createSemesterStorage({ platform: 'android', backend });
  await target.prepare();
  const original = await backend.snapshot();
  const pending = await target.prepareRestoreFiles(files);
  let backups = 0;
  backend.backup = async snapshot => {
    backups++;
    assert.deepEqual(snapshot, original);
    assert.deepEqual(await backend.snapshot(), original, 'backup precedes replacement writes');
    return { verified: true };
  };
  await assert.rejects(pending.restore(), /Confirm replacement/);
  assert.equal(backups, 0);
  assert.deepEqual(await backend.snapshot(), original);
  await pending.restore({ confirmed: true });
  assert.equal(backups, 1);
  assert.deepEqual(target.read().semesters, source.read().semesters);
});

test('missing, cancelled, unverified and failed pre-restore backups prevent all replacement writes', async () => {
  const { files } = await fixture();
  for (const backup of [undefined, async () => ({ cancelled: true }), async () => ({}),
    async () => ({ verified: false }), async () => { throw new Error('Backup storage full'); }]) {
    const backend = memoryBackend();
    const target = createSemesterStorage({ platform: 'android', backend });
    await target.prepare();
    const before = await backend.snapshot();
    const data = target.read();
    backend.backup = backup;
    const pending = await target.prepareRestoreFiles(files);
    await assert.rejects(pending.restore({ confirmed: true }));
    assert.deepEqual(await backend.snapshot(), before);
    assert.deepEqual(target.read(), data);
  }
});

test('external edits during the backup picker stop replacement even after a verified backup', async () => {
  const { files } = await fixture();
  const backend = memoryBackend();
  const target = createSemesterStorage({ platform: 'android', backend });
  await target.prepare();
  const before = await backend.snapshot();
  const modified = { ...before, 'app-settings.json': before['app-settings.json'] + ' ' };
  backend.backup = async () => { await backend.commit(modified); return { verified: true }; };
  const pending = await target.prepareRestoreFiles(files);
  await assert.rejects(pending.restore({ confirmed: true }), /Data changed while backing up/);
  assert.deepEqual(await backend.snapshot(), modified);
});
