import assert from 'node:assert/strict';
import { readFile, access, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = relative => readFile(path.join(root, relative), 'utf8');

async function filesIn(directory) {
  const entries = await readdir(path.join(root, directory), { withFileTypes: true });
  const groups = await Promise.all(entries.map(entry => {
    const relative = path.join(directory, entry.name);
    return entry.isDirectory() ? filesIn(relative) : [relative];
  }));
  return groups.flat();
}

test('the entry point and fragments reference existing assets and unique IDs', async () => {
  const entry = await read('index.html');
  const fragmentPaths = [...entry.matchAll(/data-partial="([^"]+)"/g)].map(match => match[1]);
  assert.equal(fragmentPaths.length, 7);
  const fragments = await Promise.all(fragmentPaths.map(read));
  const html = [entry, ...fragments].join('\n');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length, 'IDs must be unique across fragments');

  for (const [, reference] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (reference.startsWith('#')) assert.ok(ids.includes(reference.slice(1)), reference);
    else if (reference.startsWith('/')) await access(path.join(root, 'public', reference));
    else await access(path.join(root, reference));
  }
  for (const [, references] of html.matchAll(/aria-(?:labelledby|controls)="([^"]+)"/g)) {
    for (const id of references.split(/\s+/)) assert.ok(ids.includes(id), id);
  }
});

test('CSS imports and JavaScript module imports resolve to local files', async () => {
  const files = await filesIn('src');
  for (const file of files) {
    if (!/\.(css|js)$/.test(file)) continue;
    const content = await read(file);
    const imports = file.endsWith('.css')
      ? [...content.matchAll(/@import url\("([^"]+)"\)/g)]
      : [...content.matchAll(/from '([^']+)'/g)];
    for (const [, imported] of imports) {
      if (!imported.startsWith('.')) continue;
      await access(path.resolve(root, path.dirname(file), imported.split('?')[0]));
    }
  }
});
