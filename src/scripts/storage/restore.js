import { Capacitor, registerPlugin } from '@capacitor/core';
import { readSnapshots } from './portable-snapshots.js';

const NativeStorage = registerPlugin('RestoreStorage');

export function createRestoreSource({ platform = Capacitor.getPlatform(), plugin = NativeStorage } = {}) {
  return {
    async select() {
      if (platform !== 'android') throw new Error('Folder and ZIP restoration is available in the Android app.');
      return plugin.selectBackup();
    },
  };
}

// Accept a backup at the root or inside one enclosing directory (common in ZIPs).
function backupRoot(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('The backup could not be read.');
  const paths = Object.keys(files);
  if (paths.some(path => path === 'manifest.json' || path.startsWith('generations/'))) return files;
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
      try {
        const selected = await source.select();
        if (!selected || selected.cancelled) return null;
        const snapshot = await readSnapshots(backupRoot(selected.files));
        if (!snapshot.data) throw new Error('No complete Bunkish backup was found.');
        return semesters.prepareRestoreFiles(snapshot.files);
      } catch (error) {
        throw new Error(`Could not restore backup. ${error.message || 'The backup is invalid or corrupted.'} Existing data was not changed.`);
      } finally { selecting = false; }
    },
  };
}
