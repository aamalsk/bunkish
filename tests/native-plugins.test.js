import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { Capacitor } from '@capacitor/core';
import { requireNativePlugin } from '../src/scripts/native-plugins.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { createRestoreSource } from '../src/scripts/storage/restore.js';
import { setupBackNavigation } from '../src/scripts/back-navigation.js';

test('production entry points require Android and never choose alternative storage', async t => {
  t.mock.method(Capacitor, 'getPlatform', () => 'web');
  assert.throws(() => createSemesterStorage(), /requires the Android app/);
  assert.throws(() => setupBackNavigation(), /requires the Android app/);
  await assert.rejects(createRestoreSource().select(), /requires the Android app/);
});

test('missing required Android plugins fail explicitly', async t => {
  t.mock.method(Capacitor, 'getPlatform', () => 'android');
  t.mock.method(Capacitor, 'isPluginAvailable', () => false);
  assert.throws(() => createSemesterStorage(), /DatasetStorage is unavailable/);
  assert.throws(() => setupBackNavigation(), /BackNavigation is unavailable/);
  await assert.rejects(createRestoreSource().select(), /RestoreStorage is unavailable/);
});

test('available native plugins and injected restore pickers remain usable', async t => {
  t.mock.method(Capacitor, 'getPlatform', () => 'android');
  t.mock.method(Capacitor, 'isPluginAvailable', () => true);
  for (const name of ['DatasetStorage', 'RestoreStorage', 'BackNavigation']) {
    assert.ok(requireNativePlugin(name));
  }
  const selected = { cancelled: true };
  assert.equal(await createRestoreSource({ plugin: { async selectBackup() { return selected; } } }).select(), selected);
});

test('production JavaScript has no browser persistence access', async () => {
  async function inspect(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory);
      if (entry.isDirectory()) await inspect(path);
      else if (entry.name.endsWith('.js')) {
        assert.doesNotMatch(await readFile(path, 'utf8'), /\b(indexedDB|localStorage|sessionStorage|createWebStorage)\b/, path.pathname);
      }
    }
  }
  await inspect(new URL('../src/scripts/', import.meta.url));
});
