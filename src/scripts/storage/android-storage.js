import { registerPlugin } from '@capacitor/core';
import { createFileStorage } from './file-storage.js';
const Native = registerPlugin('DatasetStorage');
export function createAndroidStorage(plugin = Native) {
  const backend = createFileStorage({
    async read() { return (await plugin.read()).files; },
    apply: operation => plugin.apply(operation),
  });
  return {
    ...backend,
    async select() { return plugin.selectFolder(); },
    async accept() { await plugin.acceptFolder(); },
    async backup(files) { return plugin.createBackup({ files }); },
  };
}
