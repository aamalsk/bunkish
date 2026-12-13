import assert from 'node:assert/strict';
import test from 'node:test';
import { animateChange, readSwitchMotion, restoreSwitchMotion } from '../src/scripts/motion.js';

function fixture() {
  const media = { matches: false, addEventListener(name, listener) { this.listener = listener; }, removeEventListener() {} };
  const host = { matchMedia: () => media, getComputedStyle: element => ({ transform: element.transform }) };
  const effects = [];
  const element = {
    ownerDocument: { defaultView: host }, transform: 'none',
    animate(frames, timing) {
      const effect = { frames, timing, cancelled: false, cancel() { this.cancelled = true; } };
      effects.push(effect);
      return effect;
    },
  };
  let checked = 'false';
  const button = { dataset: { settingsAction: 'toggle-unverified' }, getAttribute: () => checked, querySelector: () => element };
  const content = { ownerDocument: element.ownerDocument, querySelectorAll: () => [button] };
  return { element, effects, media, content, setChecked: value => { checked = value; } };
}

test('rapid effects cancel their predecessor and never gate interaction on completion', () => {
  const ui = fixture();
  assert.equal(animateChange(ui.element), undefined);
  animateChange(ui.element);
  assert.equal(ui.effects[0].cancelled, true);
  assert.equal(ui.effects[1].timing.duration, 180);
  assert.equal(ui.effects[1].cancelled, false);
});

test('reduced motion skips effects and cancels an interrupted effect when enabled', () => {
  const ui = fixture();
  animateChange(ui.element);
  ui.media.matches = true;
  ui.media.listener({ matches: true });
  assert.equal(ui.effects[0].cancelled, true);
  animateChange(ui.element);
  assert.equal(ui.effects.length, 1);
  animateChange(null);
  animateChange({});
});

test('toggle refreshes stay quiet at rest and interrupted reversals start from the visible position', () => {
  const ui = fixture();
  restoreSwitchMotion(ui.content, readSwitchMotion(ui.content));
  assert.equal(ui.effects.length, 0);
  const before = readSwitchMotion(ui.content);
  ui.setChecked('true');
  restoreSwitchMotion(ui.content, before);
  assert.equal(ui.effects[0].frames[0].transform, 'none');
  assert.equal(ui.effects[0].frames[1].transform, 'matrix(1, 0, 0, 1, 18, 0)');
  ui.element.transform = 'matrix(1, 0, 0, 1, 7, 0)';
  const interrupted = readSwitchMotion(ui.content);
  ui.setChecked('false');
  restoreSwitchMotion(ui.content, interrupted);
  assert.equal(ui.effects[0].cancelled, true);
  assert.equal(ui.effects[1].frames[0].transform, ui.element.transform);
  assert.equal(ui.effects[1].frames[1].transform, 'none');
  ui.element.transform = 'none';
  restoreSwitchMotion(ui.content, readSwitchMotion(ui.content));
  assert.equal(ui.effects.length, 2);
});
