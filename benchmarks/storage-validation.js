// Run: node benchmarks/storage-validation.js [repository-root]
// Node/in-memory CPU timings and modeled native read volume; not SAF latency.
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { timetable } from '../tests/helpers/storage.js';
import { captureAttendanceHistory, newAttendance } from '../src/scripts/attendance/model.js';

const root = resolve(process.argv[2] || '.');
const moduleAt = path => import(pathToFileURL(resolve(root, path)));
const { createSemesterStorage } = await moduleAt('src/scripts/storage/semester-storage.js');
const { createFileStorage } = await moduleAt('src/scripts/storage/file-storage.js');
const { createPortableFiles, parsePortableFiles, byteLength } = await moduleAt('src/scripts/storage/portable-storage.js');
const totalBytes = files => Object.values(files).reduce((sum, text) => sum + byteLength(text), 0);

function disk(initial) {
  const files = { ...initial };
  const metrics = { fullReads: 0, validationReadBytes: 0, domainWrites: 0 };
  function verify(checks, inventory) {
    if (inventory) {
      metrics.fullReads++;
      metrics.validationReadBytes += totalBytes(files);
      if (Object.keys(files).some(path => !Object.hasOwn(checks, path))) throw new Error('Unexpected file');
    } else metrics.validationReadBytes += Object.keys(checks).reduce((sum, path) => sum + byteLength(files[path] || ''), 0);
    for (const [path, text] of Object.entries(checks)) {
      if ((files[path] ?? null) !== text) throw new Error('External modification');
    }
  }
  return {
    metrics,
    reset() { for (const key of Object.keys(metrics)) metrics[key] = 0; },
    async read() { metrics.fullReads++; metrics.validationReadBytes += totalBytes(files); return { ...files }; },
    async apply({ checks = {}, writes = {}, removes = [], inventory = false }) {
      verify(checks, inventory);
      const expected = { ...checks };
      for (const path of removes) {
        if (inventory) metrics.validationReadBytes += byteLength(files[path] || '');
        delete files[path]; expected[path] = null;
      }
      const paths = Object.keys(writes).sort((a, b) => a === 'manifest.json' ? 1 : b === 'manifest.json' ? -1 : a.localeCompare(b));
      for (const path of paths) {
        if (inventory && path === 'manifest.json') verify(expected, true);
        if (inventory) metrics.validationReadBytes += byteLength(files[path] || '');
        files[path] = writes[path];
        expected[path] = writes[path];
        if (!path.startsWith('transactions/')) metrics.domainWrites++;
      }
    },
  };
}

async function timings(run) {
  const samples = [];
  for (let i = 0; i < 12; i++) {
    const start = performance.now();
    await run(i);
    if (i >= 2) samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return { medianMs: +samples[4].toFixed(2), p95Ms: +samples[9].toFixed(2) };
}

const tracking = { startedOn: '2020-01-01', endedOn: '2025-12-31' };
const saved = timetable();
saved.savedAt = '2020-01-01T00:00:00.000Z';
const attendance = captureAttendanceHistory(saved, newAttendance(tracking.startedOn), new Date(2025, 11, 31, 20), tracking);
for (const count of [1, 10, 100]) {
  const semesters = Array.from({ length: count }, (_, i) => ({ id: crypto.randomUUID(), name: `Semester ${i + 1}`,
    tracking, timetable: saved, attendance, draft: null, subjectSettings: {} }));
  const data = { datasetId: crypto.randomUUID(), revision: crypto.randomUUID(), activeId: semesters[0].id, settings: {}, semesters };
  const files = await createPortableFiles(data);
  const io = disk(files);
  const backend = createFileStorage(io);
  const store = createSemesterStorage({ backend });
  await store.prepare();
  const save = await timings(async i => { io.reset(); await store.rename(data.activeId, `Renamed ${i}`); });
  const saveReads = { ...io.metrics };
  const foreground = await timings(async () => {
    io.reset();
    if (store.revalidate) await store.revalidate();
    else await parsePortableFiles(await backend.snapshot());
  });
  console.log(JSON.stringify({ semesters: count, files: Object.keys(files).length, datasetBytes: totalBytes(files),
    save, saveReads, foreground, foregroundReads: io.metrics }));
}
