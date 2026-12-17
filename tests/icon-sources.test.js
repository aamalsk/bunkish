import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const drawingHash = markup => createHash('sha256')
  .update(markup.trim().split(/\r?\n/).map(line => line.trim()).join('\n')).digest('hex');
const inventory = JSON.parse(await read('public/licenses/icon-sources.json'));

test('all existing icon IDs and welcome drawings have matching provenance records', async () => {
  const library = await read('src/components/icons.html');
  const symbols = [...library.matchAll(/<symbol id="([^"]+)"[^>]*>([\s\S]*?)<\/symbol>/g)];
  const expectedIds = [
    'refresh-ccw-dot', 'refresh-ccw', 'badge-info', 'clock-check', 'sliders-horizontal',
    'calendar-check', 'calendar-add', 'chart', 'shield', 'info', 'check', 'clock',
    'chevron', 'code', 'database', 'sigma', 'target', 'calendar', 'sliders', 'settings',
    'school', 'folder-open', 'folder-symlink', 'archive', 'archive-arrow-up',
    'storage-database', 'restore', 'back', 'arrow', 'plus', 'close', 'down', 'copy',
    'calendar-outline', 'more',
  ];
  assert.deepEqual(symbols.map(([, id]) => id), expectedIds);
  assert.equal(inventory.icons.length, 37);
  assert.equal(new Set(inventory.icons.map(icon => icon.id ?? icon.key)).size, 37);

  for (const [, id, markup] of symbols) {
    const record = inventory.icons.find(icon => icon.id === id);
    assert.ok(record, id);
    assert.equal(drawingHash(markup), record.drawing_sha256, id);
  }

  const welcome = await read('src/views/welcome.html');
  const directDrawings = [...welcome.matchAll(/<svg\b[^>]*>([\s\S]*?)<\/svg>/g)]
    .filter(([, markup]) => markup.includes('<path'));
  const welcomeRecords = inventory.icons.filter(icon => icon.file === 'src/views/welcome.html');
  assert.equal(directDrawings.length, 2);
  assert.deepEqual(directDrawings.map(([, markup]) => drawingHash(markup)),
    welcomeRecords.map(icon => icon.drawing_sha256));

  const replacements = inventory.icons.filter(icon => icon.action === 'replaced');
  assert.equal(replacements.length, 27);
  const retained = inventory.icons.filter(icon => icon.action === 'retained');
  assert.deepEqual(retained.map(icon => icon.id), [
    'refresh-ccw-dot', 'refresh-ccw', 'badge-info', 'clock-check', 'sliders-horizontal',
    'school', 'archive', 'archive-arrow-up', 'storage-database', 'restore',
  ]);
  for (const icon of retained) {
    assert.match(icon.provenance_note, /Comparison revision; original import revision is not recorded/);
  }
  for (const icon of replacements) {
    assert.equal(icon.library, 'Lucide');
    assert.match(icon.upstream_revision, /^[a-f0-9]{40}$/);
    assert.equal(icon.source,
      `https://github.com/lucide-icons/lucide/blob/${icon.upstream_revision}/icons/${icon.upstream_name}.svg`);
    assert.match(icon.upstream_svg_sha256, /^[a-f0-9]{64}$/);
  }
});

test('every icon points to complete notices in the public build assets', async () => {
  for (const icon of inventory.icons) {
    assert.ok(icon.licenses.length, icon.id ?? icon.key);
    for (const file of icon.license_files) {
      assert.ok(inventory.license_sources[file], file);
      assert.equal(file, 'licenses/THIRD_PARTY_LICENSES.txt');
      assert.ok(['2.1', '2.2', '2.3'].includes(icon.license_section));
      for (const source of icon.upstream_license_sources) {
        assert.ok(inventory.license_sources[file].includes(source), source);
      }
      const notice = await read(`public/${file}`);
      assert.ok(notice.includes(`\n${icon.license_section} `), icon.license_section);
      assert.match(notice, /Copyright/);
      assert.match(notice, /Permission to use, copy, modify|Permission is hereby granted/);
      assert.match(notice, /THE SOFTWARE IS PROVIDED/);
    }
  }
  const lucide = await read('public/licenses/THIRD_PARTY_LICENSES.txt');
  assert.match(lucide, /Lucide Icons and Contributors/);
  assert.match(lucide, /The MIT License \(MIT\)/);
  assert.match(lucide, /Cole Bemis/);
});
