import { createSemesterStorage } from './semester-storage.js';
import { createRestoreManager, createRestoreSource } from './restore.js';

// This route remains usable when the main database cannot be parsed at startup.
export function setupStorageRecovery(root, status, { local = globalThis.localStorage,
  source = createRestoreSource(), reload = () => root.defaultView.location.reload() } = {}) {
  const storage = createSemesterStorage({ local, recoveryOnly: true });
  const restoration = createRestoreManager(storage, source);
  const main = root.createElement('main');
  main.append(status);
  root.querySelector('.app-shell').replaceChildren(main);
  let busy = false;
  const button = root.createElement('button');
  button.className = 'outline-button';
  button.textContent = 'Restore from folder or ZIP file';
  button.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    button.disabled = true;
    try {
      const pending = await restoration.select();
      if (!pending || !root.defaultView.confirm(`Replace all current data with ${pending.semesters} semester(s) from this validated backup? This cannot be undone.`)) return;
      await pending.restore();
      try { reload(); }
      catch { status.textContent = 'Data restored successfully. Restart Bunkish to reload it.'; }
    } catch (error) { status.textContent = `Could not restore data. ${error.message}`; }
    finally { busy = false; button.disabled = false; }
  });
  main.append(button);
}
