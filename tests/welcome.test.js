import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { appDom } from './helpers/app-dom.js';
import { fixture } from './helpers/android-device.js';

register(new URL('./helpers/raw-loader.js', import.meta.url));
const { showWelcome } = await import('../src/scripts/welcome.js');
const { startApp } = await import('../src/scripts/app.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const backPlugin = { async addListener() { return { remove() {} }; }, async setEnabled() {} };
function completion() {
  let completed = false;
  let writes = 0;
  return {
    async getCompletion() { return { completed }; },
    async complete() { completed = true; writes++; },
    get writes() { return writes; },
  };
}

test('first launch gates dataset preparation; immediate dismissal persists across launches and folder changes', async t => {
  const plugin = completion();
  const first = await fixture();
  const dom = await appDom();
  let preparations = 0;
  const prepare = first.store.prepare.bind(first.store);
  first.store.prepare = async options => { preparations++; return prepare(options); };
  const starting = startApp({ ...dom, storage: first.store, backPlugin, welcomePlugin: plugin });
  await tick();
  assert.ok(dom.root.querySelector('.welcome-screen'));
  assert.equal(preparations, 0);
  assert.equal(plugin.writes, 0);
  assert.equal(dom.root.querySelector('.welcome-content').querySelector('button'), null);
  assert.equal(dom.root.querySelector('.welcome-actions').querySelector('button').disabled, undefined);
  await dom.root.querySelector('.welcome-actions').querySelector('button').emit('click');
  const app = await starting;
  assert.ok(app);
  t.after(() => app.destroy());
  assert.equal(preparations, 1);
  assert.equal(plugin.writes, 1);
  assert.equal(dom.root.querySelector('.welcome-screen'), null);

  // A new controller and different dataset use the same installation-level flag.
  const next = await fixture();
  const nextDom = await appDom();
  const reopened = await startApp({ ...nextDom, storage: next.store, backPlugin, welcomePlugin: plugin });
  assert.ok(reopened);
  t.after(() => reopened.destroy());
  assert.equal(nextDom.root.querySelector('.welcome-screen'), null);
  assert.equal(plugin.writes, 1);
});

test('unfinished welcome appears again on restart without writing completion', async () => {
  const plugin = completion();
  for (let i = 0; i < 2; i++) {
    const { root } = await appDom();
    void showWelcome(root, plugin);
    await tick();
    assert.ok(root.querySelector('.welcome-screen'));
  }
  assert.equal(plugin.writes, 0);
});

test('failed completion stays visible and can be retried; repeated clicks do not duplicate writes', async () => {
  const { root } = await appDom();
  let calls = 0;
  let release;
  const pending = showWelcome(root, {
    async getCompletion() { return { completed: false }; },
    async complete() {
      calls++;
      if (calls === 1) throw new Error('disk failure');
      await new Promise(resolve => { release = resolve; });
    },
  });
  await tick();
  const button = root.querySelector('.welcome-actions').querySelector('button');
  await button.emit('click');
  assert.match(root.querySelector('.welcome-actions').textContent, /Please try again/);
  assert.equal(button.disabled, false);
  const saving = button.emit('click');
  await button.emit('click');
  assert.equal(calls, 2);
  assert.ok(root.querySelector('.welcome-screen'));
  release();
  await saving;
  await pending;
  assert.equal(root.querySelector('.welcome-screen'), null);
});
