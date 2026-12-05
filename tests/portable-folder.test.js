import test from 'node:test';
import assert from 'node:assert/strict';
import { createPortableStorage } from '../src/scripts/storage/portable-folder.js';
import { createSnapshot, readSnapshots } from '../src/scripts/storage/portable-snapshots.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { memoryStorage, timetable } from './helpers/storage.js';

function fakeDirectory(name = 'portable', control = { fail: null }) {
  const children = new Map();
  function check(action) { if (control.fail?.(action)) throw new Error('Simulated provider failure'); }
  const root = {
    name, kind: 'directory', children,
    async queryPermission() { return control.revoked ? 'denied' : 'granted'; },
    async *entries() { for (const entry of children) yield entry; },
    async getDirectoryHandle(child, options = {}) {
      check('directory');
      if (children.has(child)) return children.get(child);
      if (!options.create) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' });
      const handle = fakeDirectory(child, control);
      children.set(child, handle);
      return handle;
    },
    async getFileHandle(child, options = {}) {
      if (children.has(child)) return children.get(child);
      if (!options.create) throw Object.assign(new Error('Not found'), { name: 'NotFoundError' });
      let content = '';
      const handle = {
        kind: 'file', name: child,
        async getFile() { check('read-' + child); return { async text() { return content; } }; },
        async createWritable() {
          check('open-' + child);
          return {
            async write(value) { check('write-' + child); content = value; },
            async close() { check('close-' + child); },
            async abort() {},
          };
        },
      };
      children.set(child, handle);
      return handle;
    },
  };
  return root;
}
async function source() {
  const database = createSemesterStorage({ local: memoryStorage(), platform: 'web' });
  await database.stores(database.read().activeId).timetable.save(timetable());
  return database.exportPortableFiles();
}

test('browser adapter preserves the previous snapshot across provider failures at each write stage', async () => {
  const stages = ['open-snapshot.json', 'write-snapshot.json', 'close-snapshot.json', 'read-snapshot.json', 'open-commit.json', 'write-commit.json', 'close-commit.json'];
  for (const stage of stages) {
    const control = { fail: null };
    const directory = fakeDirectory('portable', control);
    const adapter = createPortableStorage({ platform: 'web', rememberDirectory: async () => directory });
    await adapter.read();
    const files = await source();
    const first = await createSnapshot(files);
    await adapter.write(first.files);
    const second = await createSnapshot(files, first.generation);
    control.fail = action => action === stage;
    await assert.rejects(adapter.write(second.files), /provider failure/);
    control.fail = null;
    const result = await readSnapshots((await adapter.read()).files);
    // A close error may occur after the complete commit became visible. Both complete outcomes are safe.
    assert.ok([first.generation, second.generation].includes(result.generation));
    assert.ok(result.generations.some(item => item.generation === first.generation));
  }
});

test('browser adapter refuses overwrites and supports persisted handles and revoked permissions', async () => {
  const control = {};
  const directory = fakeDirectory('portable', control);
  const options = { platform: 'web', rememberDirectory: async () => directory };
  const adapter = createPortableStorage(options);
  await adapter.read();
  const snapshot = await createSnapshot(await source());
  await adapter.write(snapshot.files);
  await assert.rejects(adapter.write(snapshot.files), /already exists/);
  const restarted = createPortableStorage(options);
  assert.equal((await readSnapshots((await restarted.read()).files)).generation, snapshot.generation);
  control.revoked = true;
  await assert.rejects(restarted.read(), /revoked/);
});

test('browser adapter rejects traversal, mixed generations and invalid digests before creating any generation', async () => {
  const directory = fakeDirectory();
  const adapter = createPortableStorage({ platform: 'web', rememberDirectory: async () => directory });
  await adapter.read();
  const snapshot = await createSnapshot(await source());
  const paths = Object.keys(snapshot.files);
  await assert.rejects(adapter.write({ '../manifest.json': 'bad' }), /paths/);
  await assert.rejects(adapter.write({ ...snapshot.files, [paths[1]]: '{"sha256":"bad"}' }), /digest/);
  assert.equal(directory.children.size, 0);
});

test('Android adapter blocks unsafe old bridges and propagates permission and provider failures', async () => {
  let writes = 0;
  const outdated = createPortableStorage({ platform: 'android', plugin: {
    async capabilities() { return {}; },
    async writeDirectory() { writes++; },
  } });
  await assert.rejects(outdated.write({}), /Rebuild/);
  assert.equal(writes, 0);
  const adapter = createPortableStorage({ platform: 'android', plugin: {
    async capabilities() { return { snapshots: 2 }; },
    async readDirectory() { throw Object.assign(new Error('Revoked'), { code: 'ACCESS_REVOKED' }); },
    async writeDirectory() { throw new Error('Provider write failed'); },
  } });
  await assert.rejects(adapter.read(), { code: 'ACCESS_REVOKED' });
  await assert.rejects(adapter.write({}), /Provider write failed/);
});
