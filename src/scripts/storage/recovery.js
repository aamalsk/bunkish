import { createSemesterStorage } from './semester-storage.js';
import { createPortableStorage } from './portable-folder.js';
import { readSnapshots } from './portable-snapshots.js';

// This route remains usable when the main database cannot be parsed at startup.
export function setupStorageRecovery(root, status, { local = globalThis.localStorage,
  folder = createPortableStorage(), reload = () => root.defaultView.location.reload() } = {}) {
  const storage = createSemesterStorage({ local, recoveryOnly: true });
  const main = root.createElement('main');
  const shell = root.querySelector('.app-shell');
  main.append(status);
  shell.replaceChildren(main);
  let busy = false;
  function button(label, action) {
    const element = root.createElement('button');
    element.className = 'outline-button';
    element.textContent = label;
    element.addEventListener('click', async () => {
      if (busy) return;
      if (!root.defaultView.confirm('Replace current data with this backup? The existing database will be preserved first.')) return;
      busy = true;
      element.disabled = true;
      try { await action(); reload(); }
      catch (error) { status.textContent = `Could not restore data. ${error.message}`; }
      finally { busy = false; element.disabled = false; }
    });
    main.append(element);
  }
  button('Restore from portable folder', async () => {
    const selected = await folder.select();
    const snapshot = await readSnapshots(selected.files);
    if (!snapshot.data) throw new Error('No complete backup was found.');
    await storage.restorePortableFiles(snapshot.files);
  });
  for (const record of storage.listRecovery()) {
    button(`Restore ${record.reason} · ${record.createdAt}`, () => storage.restoreRecovery(record.id));
  }
}
