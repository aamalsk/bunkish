import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { compareVersions, releaseResult, renderNotes, CHECK_INTERVAL } from '../src/scripts/updater/release.js';
import { createUpdater } from '../src/scripts/updater/controller.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { createPortableFiles, parsePortableFiles } from '../src/scripts/storage/portable-storage.js';

const release = () => JSON.parse(readFileSync(new URL('./fixtures/bunkish-release.json', import.meta.url), 'utf8'));
const response = () => ({ status: 200, body: JSON.stringify(release()) });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(overrides = {}) {
  const calls = [], changes = [];
  let time = 1000000000, preferences = {}, event, removed = false, safe = true;
  const plugin = {
    async addListener(name, handler) { if (name === 'downloadProgress') event = handler; return { remove() { removed = true; } }; },
    async getInfo() { return { version: '0.1.0', lastAutomaticCheck: 0 }; },
    async fetchLatest() { calls.push('check'); return response(); },
    async recordAutomaticCheck() { calls.push('stamp'); },
    async download(options) { calls.push(['download', options]); },
    async cancel() { calls.push('cancel'); },
    async installationPermission() { return { allowed: true }; },
    async openInstallationSettings() { calls.push('settings'); return { allowed: true }; },
    async install() { calls.push('install'); return { status: 'cancelled' }; },
    ...overrides,
  };
  const updater = createUpdater({ plugin, now: () => time, canPresent: () => safe,
    preferences: { get: () => preferences, canSave: () => true, async save(value) { preferences = value; } },
    async prepareInstall() { calls.push('flush'); }, onChange: state => changes.push({ ...state }) });
  return { updater, calls, changes, plugin, emit: data => event(data), advance: amount => { time += amount; }, safe: value => { safe = value; },
    get removed() { return removed; }, get preferences() { return preferences; } };
}

test('numeric versions support v prefix, equality and downgrade prevention', () => {
  assert.equal(compareVersions('v0.1.10', '0.1.9'), 1);
  assert.equal(compareVersions('0.1.0', 'v0.1.0'), 0);
  assert.equal(compareVersions('0.9.9', 'v1.0.0'), -1);
  for (const version of ['1.0', '01.0.0', '0.1.0-beta', null, '1.2.9007199254740992']) assert.throws(() => compareVersions(version, '0.1.0'));
  assert.equal(releaseResult(response(), '0.1.1'), null);
  assert.equal(releaseResult(response(), '0.2.0'), null);
  assert.equal(releaseResult(response(), '0.1.0').version, 'v0.1.1');
});

test('release validation distinguishes unavailable, rate-limited and malformed metadata', () => {
  assert.throws(() => releaseResult({ status: 404 }, '0.1.0'), /no public release/);
  for (const status of [403, 429]) assert.throws(() => releaseResult({ status }, '0.1.0'), /limiting requests/);
  assert.throws(() => releaseResult({ status: 500 }, '0.1.0'), /could not complete/);
  assert.throws(() => releaseResult({ status: 200, body: '{' }, '0.1.0'), /malformed/);
  const mutations = [r => { r.assets = []; }, r => { r.tag_name = 'oops'; }, r => { r.published_at = null; },
    r => { r.assets[1].digest = null; }, r => { r.assets[1].size = 0; }, r => { r.assets[1].browser_download_url = 'http://github.com/evil.apk'; },
    r => { r.assets[1].browser_download_url = 'https://github.com/aamalsk/bunkish/releases/latest/download/Bunkish.apk'; },
    r => { r.assets[1].browser_download_url = 'https://github.com/other/repo/releases/download/v0.1.1/Bunkish.apk'; },
    r => { r.assets.push(r.assets[1]); }, r => { r.draft = true; }, r => { r.prerelease = true; }];
  for (const mutate of mutations) { const body = release(); mutate(body); assert.throws(() => releaseResult({ status: 200, body }, '0.1.0')); }
});

test('Markdown uses inert tags and escapes HTML, scripts, links and images', () => {
  const html = renderNotes('# Heading\n\nA **bold** paragraph\n- item\n1. another\n<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n[x](javascript:alert(1))');
  assert.match(html, /<h4>Heading<\/h4>/); assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<ul><li>item/); assert.match(html, /<ol><li>another/);
  assert.ok(!/<script|<img|<a /.test(html)); assert.match(html, /&lt;script&gt;/);
});

test('automatic checks are throttled, deferred, dismissible and manual checks ignore the interval', async () => {
  const f = fixture(); await f.updater.ready;
  f.safe(false); await f.updater.check();
  assert.equal(f.updater.state.mode, 'available'); assert.equal(f.updater.state.visible, false);
  f.safe(true); f.updater.wake(); assert.equal(f.updater.state.visible, true);
  await f.updater.dismiss(); await f.updater.check();
  assert.equal(f.calls.filter(c => c === 'check').length, 1);
  await f.updater.check(true); assert.equal(f.updater.state.visible, true);
  assert.equal(f.calls.filter(c => c === 'check').length, 2);
  await f.updater.dismiss(); f.advance(CHECK_INTERVAL); await f.updater.check();
  assert.equal(f.calls.filter(c => c === 'check').length, 3); f.updater.destroy(); assert.equal(f.removed, true);
});

test('persisted timestamp suppresses a startup check and disabling automatic checks preserves manual checks', async () => {
  const f = fixture({ async getInfo() { return { version: '0.1.0', lastAutomaticCheck: 1000000000 }; } });
  await f.updater.check(); assert.equal(f.calls.length, 0);
  await f.updater.toggle(); assert.equal(f.preferences.automaticallyCheckUpdates, false);
  f.advance(CHECK_INTERVAL); await f.updater.check(); assert.equal(f.calls.length, 0);
  await f.updater.check(true); assert.equal(f.updater.state.mode, 'available');
  assert.equal(f.calls.filter(c => c === 'check').length, 1); f.updater.destroy();
});

test('automatic failures are quiet and throttled; manual errors are visible', async () => {
  const f = fixture({ async fetchLatest() { throw new Error('Network unavailable'); } });
  await f.updater.check(); assert.equal(f.updater.state.visible, false); assert.equal(f.updater.state.mode, 'error');
  assert.equal(f.updater.state.message, 'Network unavailable'); await f.updater.check(); assert.equal(f.calls.length, 1);
  await f.updater.check(true); assert.equal(f.updater.state.visible, true); f.updater.destroy();
});

test('duplicate checks and stale results after destruction are ignored', async () => {
  const request = deferred(); let checks = 0;
  const f = fixture({ fetchLatest() { checks++; return request.promise; } });
  const checking = f.updater.check(true); await tick(); await f.updater.check(true); assert.equal(checks, 1);
  f.updater.destroy(); const count = f.changes.length; request.resolve(response()); await checking;
  assert.equal(f.changes.length, count);
});

test('progress events are correlated, monotonic and followed by verification and safe installation', async () => {
  const request = deferred(); const f = fixture({ download(options) { f.calls.push(['download', options]); return request.promise; } });
  await f.updater.check(true); const downloading = f.updater.download(); await f.updater.download();
  const options = f.calls.find(c => Array.isArray(c))[1];
  f.emit({ id: 'stale', bytes: 100 }); assert.equal(f.updater.state.bytes, 0);
  f.emit({ id: options.id, bytes: 100 }); assert.equal(f.updater.state.bytes, 100);
  f.emit({ id: options.id, bytes: 50 }); assert.equal(f.updater.state.bytes, 100);
  f.emit({ id: options.id, phase: 'verifying', bytes: options.size }); assert.equal(f.updater.state.mode, 'verifying');
  await f.updater.check(); assert.equal(f.calls.filter(c => c === 'check').length, 1);
  request.resolve(); await downloading;
  assert.ok(f.calls.indexOf('flush') < f.calls.indexOf('install'));
  assert.equal(f.updater.state.mode, 'result'); assert.match(f.updater.state.message, /cancelled/); f.updater.destroy();
});

test('cancellation waits for native cleanup and cannot install from a stale download callback', async () => {
  const request = deferred(), cleanup = deferred();
  const f = fixture({ download() { return request.promise; }, cancel() { return cleanup.promise; } });
  await f.updater.check(true); const downloading = f.updater.download(); const cancelling = f.updater.dismiss();
  assert.equal(f.updater.state.mode, 'cancelling'); await f.updater.check(true);
  cleanup.resolve(); await cancelling; request.resolve(); await downloading;
  assert.equal(f.updater.state.visible, false); assert.ok(!f.calls.includes('install')); f.updater.destroy();
});

test('verification and interrupted-download failures clean up without requesting installation', async () => {
  for (const message of ['checksum failed', 'size incorrect', 'package identity', 'signing identity', 'version code', 'interrupted', 'storage full']) {
    const f = fixture({ async download() { throw new Error(message); } });
    await f.updater.check(true); await f.updater.download();
    assert.equal(f.updater.state.mode, 'error'); assert.equal(f.updater.state.message, message);
    assert.ok(f.calls.includes('cancel')); assert.ok(!f.calls.includes('install')); f.updater.destroy();
  }
});

test('permission settings are explicit, deduplicated and denial cancels the attempt', async () => {
  for (const allowed of [true, false]) {
    const permission = deferred();
    const f = fixture({ async installationPermission() { return { allowed: false }; }, openInstallationSettings() { f.calls.push('settings'); return permission.promise; } });
    await f.updater.check(true); await f.updater.download(); assert.equal(f.updater.state.mode, 'permission');
    assert.ok(!f.calls.includes('settings'));
    const opening = f.updater.openPermission(); await f.updater.openPermission(); f.updater.foreground(); await tick();
    assert.equal(f.calls.filter(c => c === 'settings').length, 1);
    assert.equal(f.calls.filter(c => c === 'check').length, 1);
    permission.resolve({ allowed }); await opening;
    assert.equal(f.calls.includes('install'), allowed); assert.equal(f.updater.state.mode, 'result'); f.updater.destroy();
  }
});

test('installer failure and permission dismissal use disposable native attempts', async () => {
  const f = fixture({ async install() { throw new Error('Installer unavailable'); } });
  await f.updater.check(true); await f.updater.download(); assert.equal(f.updater.state.mode, 'error'); assert.ok(f.calls.includes('cancel'));
  f.updater.destroy();
  const g = fixture({ async installationPermission() { return { allowed: false }; } });
  await g.updater.check(true); await g.updater.download(); await g.updater.dismiss();
  assert.ok(g.calls.includes('cancel')); assert.equal(g.updater.state.visible, false); g.updater.destroy();
});

test('automatic preference survives portable storage serialization', async () => {
  const body = { datasetId: '00000000-0000-4000-8000-000000000001', revision: '00000000-0000-4000-8000-000000000002', activeId: '00000000-0000-4000-8000-000000000003', settings: { automaticallyCheckUpdates: false },
    semesters: [{ id: '00000000-0000-4000-8000-000000000003', name: 'Semester 1', tracking: { startedOn: '2026-12-01', endedOn: null }, timetable: null, attendance: null, draft: null, subjectSettings: {} }] };
  const files = await createPortableFiles(body); const restored = await parsePortableFiles(files);
  assert.equal(restored.settings.automaticallyCheckUpdates, false);
  let persisted = files;
  const store = createSemesterStorage({ backend: { async load() { return persisted; }, async snapshot() { return persisted; }, async commit(next) { persisted = next; } } });
  await store.prepare(); await store.saveSettings({ ...store.read().settings, automaticallyCheckUpdates: true });
  const reopened = createSemesterStorage({ backend: { async load() { return persisted; } } });
  await reopened.prepare(); assert.equal(reopened.read().settings.automaticallyCheckUpdates, true);
});

test('backgrounding a download cancels it and late callbacks cannot install', async () => {
  const download = deferred(); const f = fixture({ download() { return download.promise; } });
  await f.updater.check(true); const running = f.updater.download();
  f.updater.background(); await tick(); assert.ok(f.calls.includes('cancel'));
  download.resolve(); await running; assert.ok(!f.calls.includes('install')); assert.equal(f.updater.state.visible, true);
  assert.match(f.updater.state.message, /Download cancelled.*Bunkish.*beginning/);
  f.updater.foreground(); await tick();
  assert.equal(f.updater.state.mode, 'result');
  f.updater.destroy();
});

test('a restored native installer blocks new checks until its result arrives', async () => {
  let externalEvent;
  const f = fixture({
    async addListener(name, handler) { if (name === 'externalResult') externalEvent = handler; return { remove() {} }; },
    async getInfo() { return { version: '0.1.0', externalPending: true, lastAutomaticCheck: 0 }; },
  });
  await f.updater.ready; assert.equal(f.updater.state.mode, 'installing');
  f.updater.foreground(); await f.updater.check(true); assert.equal(f.calls.length, 0);
  externalEvent({ status: 'cancelled' }); assert.equal(f.updater.state.mode, 'result');
  await f.updater.dismiss(); await f.updater.check(true); assert.equal(f.calls.filter(c => c === 'check').length, 1);
  f.updater.destroy();
});

test('an unavailable native updater does not expose a false up-to-date result', async () => {
  const f = fixture({ async getInfo() { throw new Error('Package information unavailable'); } });
  await f.updater.check(true); assert.equal(f.updater.state.mode, 'error'); assert.equal(f.updater.state.visible, true);
  assert.equal(f.calls.length, 0); f.updater.destroy();
});

test('manual up-to-date result includes installed version and automatic disabling suppresses an in-flight notification', async () => {
  const f = fixture({ async getInfo() { return { version: '0.1.1', lastAutomaticCheck: 0 }; } });
  await f.updater.check(true); assert.equal(f.updater.state.mode, 'current'); assert.match(f.updater.state.message, /0.1.1/); f.updater.destroy();
  const request = deferred(); const g = fixture({ fetchLatest() { return request.promise; } });
  const checking = g.updater.check(); await tick(); await g.updater.toggle(); request.resolve(response()); await checking;
  assert.equal(g.updater.state.visible, false); g.updater.wake(); assert.equal(g.updater.state.visible, false); g.updater.destroy();
});


test('background cancellation waits for cleanup, survives a quick return and restarts at zero', async () => {
  const first = deferred(), cleanup = deferred(), second = deferred();
  let attempts = 0;
  const f = fixture({ download(options) { f.calls.push(['download', options]); return ++attempts === 1 ? first.promise : second.promise; },
    cancel() { f.calls.push('cancel'); return cleanup.promise; } });
  await f.updater.check(true); const running = f.updater.download();
  const id = f.calls.find(c => Array.isArray(c))[1].id;
  f.emit({ id, bytes: 200 }); f.updater.background(); f.updater.foreground();
  assert.equal(f.updater.state.mode, 'cancelling');
  await f.updater.download(); assert.equal(attempts, 1);
  cleanup.resolve(); await tick();
  assert.equal(f.updater.state.mode, 'result'); assert.equal(f.updater.state.visible, true);
  assert.match(f.updater.state.message, /Download cancelled/);
  first.resolve(); await running; assert.ok(!f.calls.includes('install'));
  await f.updater.dismiss(); await f.updater.check(true);
  const retry = f.updater.download(); assert.equal(f.updater.state.bytes, 0);
  f.emit({ id, bytes: 300 }); assert.equal(f.updater.state.bytes, 0);
  assert.equal(attempts, 2); second.resolve(); await retry; f.updater.destroy();
});

test('native background cancellation reports a result even before visibility delivery', async () => {
  const f = fixture({ async download() { throw Object.assign(new Error('Download cancelled.'), { code: 'DOWNLOAD_BACKGROUNDED' }); } });
  await f.updater.check(true); await f.updater.download(); f.updater.foreground(); await tick();
  assert.equal(f.updater.state.mode, 'result'); assert.equal(f.updater.state.visible, true);
  assert.match(f.updater.state.message, /Download cancelled/); assert.ok(!f.calls.includes('install')); f.updater.destroy();
});

test('backgrounding verification cancels, but permission settings and installer retain the APK', async () => {
  const download = deferred(); const f = fixture({ download(options) { f.calls.push(['download', options]); return download.promise; } });
  await f.updater.check(true); const running = f.updater.download();
  f.emit({ id: f.calls.find(c => Array.isArray(c))[1].id, phase: 'verifying', bytes: release().assets[1].size });
  assert.equal(f.updater.state.mode, 'verifying'); f.updater.background(); await tick();
  download.resolve(); await running; assert.ok(f.calls.includes('cancel')); assert.ok(!f.calls.includes('install')); f.updater.destroy();
  const permission = deferred(), install = deferred();
  const g = fixture({ async installationPermission() { return { allowed: false }; },
    openInstallationSettings() { return permission.promise; }, install() { return install.promise; } });
  await g.updater.check(true); await g.updater.download();
  const opening = g.updater.openPermission(); g.updater.background(); g.updater.foreground(); await tick();
  assert.equal(g.updater.state.mode, 'permission-settings'); assert.ok(!g.calls.includes('cancel'));
  permission.resolve({ allowed: true }); await tick();
  assert.equal(g.updater.state.mode, 'installing'); g.updater.background(); g.updater.foreground(); await tick();
  assert.ok(!g.calls.includes('cancel')); install.resolve({ status: 'cancelled' }); await opening; g.updater.destroy();
});
