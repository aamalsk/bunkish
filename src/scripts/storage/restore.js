import { requireNativePlugin } from '../native-plugins.js';
import { parsePortableFiles } from './portable-storage.js';

export function createRestoreSource({ plugin } = {}) {
  return {
    async select() {
      return (plugin || requireNativePlugin('RestoreStorage')).selectBackup();
    },
  };
}

// Accept a backup at the root or inside one enclosing directory (common in ZIPs).
function backupRoot(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('The backup could not be read.');
  const paths = Object.keys(files);
  if (paths.some(path => path === 'manifest.json')) return files;
  const prefix = paths[0]?.split('/')[0] + '/';
  if (!paths.length || paths.some(path => !path.startsWith(prefix))) throw new Error('No Bunkish backup was found. Select its folder or a ZIP containing it.');
  return Object.fromEntries(Object.entries(files).map(([path, value]) => [path.slice(prefix.length), value]));
}

export function createRestoreManager(semesters, source = createRestoreSource()) {
  let selecting = false;
  return {
    async select() {
      if (selecting) throw new Error('The backup picker is already open.');
      selecting = true;
      const version = semesters.connectionVersion;
      try {
        const selected = await source.select();
        if (!selected || selected.cancelled) return null;
        const files = backupRoot(selected.files);
        await parsePortableFiles(files);
        if (version !== semesters.connectionVersion) throw new Error('The data folder changed while selecting the backup. Select it again.');
        return await semesters.prepareRestoreFiles(files);
      } catch (error) {
        throw new Error(`Could not restore backup. ${error.message || 'The backup is invalid or corrupted.'} Existing data was not changed.`);
      } finally { selecting = false; }
    },
  };
}
