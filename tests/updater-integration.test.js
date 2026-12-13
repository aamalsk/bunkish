import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { register } from 'node:module';
import { appDom } from './helpers/app-dom.js';
import { fixture } from './helpers/android-device.js';

register(new URL('./helpers/raw-loader.js', import.meta.url));
const { startApp } = await import('../src/scripts/app.js');
const release = JSON.parse(await readFile(new URL('./fixtures/bunkish-release.json', import.meta.url), 'utf8'));
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(condition) {
  for (let i = 0; i < 100; i++) { if (condition()) return; await tick(); }
  throw new Error('Updater transition did not complete');
}
async function boot(t, options = {}) {
  const device = await fixture(); const dom = await appDom();
  let back, progress, checks = 0, cleanup = 0, removed = false;
  const plugin = {
    async addListener(name, handler) { if (name === 'downloadProgress') progress = handler; return { remove() { removed = true; } }; },
    async getInfo() { return { version: '0.1.0', lastAutomaticCheck: 0 }; },
    async recordAutomaticCheck() {},
    async fetchLatest() { checks++; return { status: 200, body: release }; },
    async download() {}, async installationPermission() { return { allowed: false }; },
    async openInstallationSettings() { return { allowed: false }; },
    async cancel() { cleanup++; }, ...options,
  };
  const app = await startApp({ ...dom, storage: device.store, updaterPlugin: plugin,
    backPlugin: { async addListener(name, callback) { back = callback; return { remove() {} }; }, async setEnabled() {} } });
  assert.ok(app); t.after(() => app.destroy());
  await app.updater.ready;
  return { ...device, ...dom, app, back: () => back(), progress: value => progress(value),
    get checks() { return checks; }, get cleanup() { return cleanup; }, get removed() { return removed; } };
}

test('automatic notification uses the app modal, Android back dismisses it and settings show native version', async t => {
  const f = await boot(t); await until(() => f.app.updater.state.visible);
  assert.equal(f.root.querySelector('.updater-dialog').open, true);
  assert.match(f.root.querySelector('.updater-dialog').textContent, /Update available.*Installed version: 0.1.0/s);
  f.back(); await tick(); assert.equal(f.root.querySelector('.updater-dialog').open, false);
  await f.click('[data-view="settings"]');
  assert.equal(f.root.querySelector('[data-settings-action="check-updates"]'), null);
  assert.match(f.root.querySelector('[data-settings-content]').innerHTML, /href="#refresh-ccw-dot"/);
  await f.click('[data-settings-action="updates"]');
  assert.match(f.root.querySelector('#settings-view').textContent, /Current version0.1.0/);
  f.back(); await tick();
  assert.ok(f.root.querySelector('[data-settings-action="updates"]'));
  await f.click('[data-settings-action="updates"]');
  await f.click('[data-settings-action="back"]');
  assert.ok(f.root.querySelector('[data-settings-action="updates"]'));
  await f.click('[data-settings-action="updates"]');
  assert.equal(f.root.querySelector('[data-settings-action="toggle-updates"]').attributes['aria-checked'], 'true');
  await f.click('[data-settings-action="toggle-updates"]'); assert.equal(f.store.read().settings.automaticallyCheckUpdates, false);
  await f.click('[data-settings-action="check-updates"]');
  assert.equal(f.root.querySelector('.updater-dialog').open, true); assert.equal(f.checks, 2);
  f.app.destroy(); assert.equal(f.removed, true);
});

test('an automatic notification waits for timetable editing to finish and existing modals to close', async t => {
  let respond;
  const result = new Promise(resolve => { respond = resolve; });
  const f = await boot(t, { fetchLatest() { return result; } });
  await f.click('[data-view="timetable"]'); respond({ status: 200, body: release });
  await until(() => f.app.updater.state.mode === 'available'); assert.equal(f.app.updater.state.visible, false);
  const existing = f.root.querySelector('[data-settings-dialog]'); existing.showModal();
  // Avoid settings.onNavigate closing its own dialog while testing deferral.
  f.app.updater.wake(); assert.equal(f.app.updater.state.visible, false);
  existing.close(); await f.click('[data-view="attendance"]'); await until(() => f.app.updater.state.visible);
});

test('back during download cancels and ignores late progress', async t => {
  let finish; const result = new Promise(resolve => { finish = resolve; });
  const f = await boot(t, { async download(options) {
    f.progress({ id: options.id, bytes: 2359296, phase: 'downloading' }); return result;
  } });
  await until(() => f.app.updater.state.visible);
  await f.click('[data-update-action="download"]');
  assert.match(f.root.querySelector('.updater-download-notice').textContent, /Keep Bunkish open until the download finishes\. Leaving the app will cancel the download\./);
  assert.match(f.root.querySelector('[data-percent]').textContent, /50%/);
  assert.equal(Number(f.root.querySelector('progress').value || f.root.querySelector('progress').attributes.value), 50);
  f.back(); await until(() => !f.app.updater.state.visible); assert.equal(f.cleanup, 1);
  finish(); await tick(); assert.equal(f.app.updater.state.mode, 'idle');
});

test('manual unavailable releases show an honest error while automatic startup stays quiet', async t => {
  const f = await boot(t, { async fetchLatest() { return { status: 404 }; } });
  await until(() => f.app.updater.state.mode === 'error'); assert.equal(f.app.updater.state.visible, false);
  await f.click('[data-view="settings"]'); await f.click('[data-settings-action="updates"]'); await f.click('[data-settings-action="check-updates"]');
  assert.match(f.root.querySelector('.updater-dialog').textContent, /Update unavailable.*no public release/s);
});

test('permission return drains real app save queues before invoking the native installer', async t => {
  let installs = 0;
  const f = await boot(t, {
    async openInstallationSettings() { return { allowed: true }; },
    async install() {
      installs++;
      assert.equal(f.store.isBusy(), false);
      assert.equal(f.app.attendance.isBusy(), false);
      assert.equal(f.app.timetable.isBusy(), false);
      return { status: 'cancelled' };
    },
  });
  await until(() => f.app.updater.state.visible);
  await f.click('[data-update-action="download"]'); await until(() => f.app.updater.state.mode === 'permission');
  f.root.hidden = true; await f.root.emit('visibilitychange');
  f.root.hidden = false; const foreground = f.root.emit('visibilitychange');
  await f.click('[data-update-action="permission"]'); await foreground;
  await until(() => f.app.updater.state.mode === 'result');
  assert.equal(installs, 1); assert.match(f.app.updater.state.message, /cancelled/);
});

test('native updater initialization failure leaves attendance and settings usable', async t => {
  const device = await fixture(), dom = await appDom();
  const app = await startApp({ ...dom, storage: device.store,
    updaterPlugin: { async addListener() { return { remove() {} }; }, async getInfo() { throw new Error('Updater unavailable'); } },
    backPlugin: { async addListener() { return { remove() {} }; }, async setEnabled() {} } });
  t.after(() => app.destroy());
  assert.ok(app); await tick(); assert.equal(app.updater.state.mode, 'error');
  await dom.click('[data-view="settings"]'); await dom.click('[data-settings-action="updates"]'); await dom.click('[data-settings-action="check-updates"]');
  assert.match(dom.root.querySelector('.updater-dialog').textContent, /Updater unavailable/);
});


test('returning after background cancellation shows the reason in the updater dialog', async t => {
  let finish; const result = new Promise(resolve => { finish = resolve; });
  const f = await boot(t, { download() { return result; } });
  await until(() => f.app.updater.state.visible); await f.click('[data-update-action="download"]');
  f.root.hidden = true; await f.root.emit('visibilitychange');
  await until(() => f.app.updater.state.mode === 'result');
  f.root.hidden = false; await f.root.emit('visibilitychange');
  assert.equal(f.root.querySelector('.updater-dialog').open, true);
  assert.match(f.root.querySelector('.updater-dialog').textContent, /Download cancelled because Bunkish went into the background/);
  assert.equal(f.cleanup, 1); finish(); await tick();
  assert.equal(f.app.updater.state.mode, 'result');
});
