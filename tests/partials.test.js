import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPartials } from '../src/scripts/partials.js';

function createRoot(paths) {
  const placeholders = paths.map(path => ({
    dataset: { partial: path },
    replacement: null,
    replaceWith(fragment) { this.replacement = fragment; },
  }));
  return {
    placeholders,
    querySelectorAll: () => placeholders,
    createElement: () => ({
      set innerHTML(html) { this.content = { html }; },
    }),
  };
}

test('bundled fragments mount in the original placeholder order', () => {
  const root = createRoot(['header.html', 'attendance.html']);
  const templates = {
    'attendance.html': '<main>Attendance</main>',
    'header.html': '<header>Bunkish</header>',
  };

  loadPartials(templates, root);
  assert.deepEqual(root.placeholders.map(item => item.replacement.html), [
    '<header>Bunkish</header>',
    '<main>Attendance</main>',
  ]);
});

test('a missing fragment reports its path and leaves the page unmodified', () => {
  const root = createRoot(['header.html', 'missing.html']);
  const templates = { 'header.html': '<header>Bunkish</header>' };

  assert.throws(() => loadPartials(templates, root), /Missing HTML fragment: missing\.html/);
  assert.ok(root.placeholders.every(item => item.replacement === null));
});
