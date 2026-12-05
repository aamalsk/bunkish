import { createPortableStorage } from './portable-folder.js';
import { parsePortableFiles } from './portable-storage.js';

export function createPortableManager(semesters, folder = createPortableStorage()) {
  let queue = Promise.resolve();
  let connected = false;
  let location = null;

  async function sync() {
    if (!connected) return;
    await folder.write(await semesters.exportPortableFiles());
  }
  function scheduleSync() {
    queue = queue.then(sync).catch(() => {});
  }
  async function select() {
    const result = await folder.select();
    connected = result.connected;
    location = result.location;
    if (result.files && Object.keys(result.files).length) {
      parsePortableFiles(result.files);
      await sync();
    } else {
      await sync();
    }
    return { connected, location, restored: false };
  }
  async function restore() {
    const result = await folder.read();
    if (!result.connected) throw new Error('Select a storage folder first.');
    const imported = parsePortableFiles(result.files);
    await semesters.restorePortableFiles(result.files);
    await sync();
    return { activeId: imported.activeId, location: result.location };
  }
  async function refresh() {
    const result = await folder.read();
    connected = result.connected;
    location = result.location;
    return { connected, location };
  }
  return {
    select,
    restore,
    refresh,
    scheduleSync,
    whenIdle() { return queue; },
    async exportNow() { await sync(); },
  };
}
