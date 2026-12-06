import test from 'node:test';
import assert from 'node:assert/strict';
import { createFileStorage as createRawFileStorage } from '../src/scripts/storage/file-storage.js';
import { createSemesterStorage } from '../src/scripts/storage/semester-storage.js';
import { createPortableFiles, parsePortableFiles } from '../src/scripts/storage/portable-storage.js';
import { newAttendance, captureAttendanceHistory, markClassAttendance, getHistoricalClasses, computeSubjectStats } from '../src/scripts/attendance/model.js';
import { timetable } from './helpers/storage.js';

// The external destination is independent of fault-injected dataset writes.
function createFileStorage(io) {
  return { ...createRawFileStorage(io), async backup() { return { verified: true }; } };
}

function disk(initial = {}) {
  const files = structuredClone(initial);
  let count = 0;
  let failAt = Infinity;
  let dead = false;
  let partial = false;
  const events = [];
  function boundary(path) {
    events.push(path);
    if (dead || ++count === failAt) { dead = true; throw new Error('Interrupted / storage full'); }
  }
  return {
    files, events,
    fail(at, tear = false) { count = 0; failAt = at; dead = false; partial = tear; },
    resume() { failAt = Infinity; dead = false; },
    async read() { if (dead) throw new Error('Access revoked'); return structuredClone(files); },
    async apply({ checks = {}, writes = {}, removes = [], inventory = false }) {
      if (inventory && (Object.keys(files).some(path => !Object.hasOwn(checks, path))
        || Object.entries(checks).some(([path, text]) => (files[path] ?? null) !== text))) {
        throw Object.assign(new Error('Storage files changed outside Bunkish.'), { code: 'RECOVERY_CONFLICT' });
      }
      for (const [path, text] of Object.entries(checks)) assert.equal(files[path] ?? null, text, 'conflicting external edit');
      for (const path of removes) { boundary('remove:' + path); delete files[path]; }
      const paths = Object.keys(writes).sort((a, b) => a === 'manifest.json' ? 1 : b === 'manifest.json' ? -1 : a.localeCompare(b));
      for (const path of paths) {
        try { boundary('write:' + path); }
        catch (error) { if (partial) files[path] = writes[path].slice(0, Math.floor(writes[path].length / 2)); throw error; }
        files[path] = writes[path];
      }
    },
  };
}
async function fixture() {
  const io = disk();
  const repository = createSemesterStorage({ backend: createFileStorage(io) });
  await repository.prepare();
  await repository.stores(repository.read().activeId).timetable.save(timetable('Original'));
  return { io, repository, original: structuredClone(io.files) };
}

test('interrupted timetable saves recover timetable and attendance together at every write boundary', async () => {
  const morning = new Date(2026, 11, 7, 8);
  const io = disk();
  const store = createSemesterStorage({ backend: createFileStorage(io), now: () => morning });
  await store.prepare();
  const id = store.read().activeId;
  const scoped = store.stores(id);
  const tracking = { startedOn: '2026-11-30', endedOn: '2026-12-07' };
  await store.setTracking(id, tracking);
  const previous = timetable();
  previous.savedAt = new Date(2026, 10, 30, 8).toISOString();
  const removed = previous.days.Monday[0].id;
  previous.days.Monday.push({ id: 'kept', subjectId: 'subject-1', start: '11:00', end: '12:00' });
  await scoped.timetable.save(previous);
  await scoped.attendance.save(markClassAttendance(captureAttendanceHistory(previous, null, morning, tracking), '2026-11-30', removed, 'verified', morning));
  const edited = structuredClone(previous);
  edited.days.Monday.shift();
  edited.savedAt = morning.toISOString();
  await scoped.timetable.writeDraft({ data: edited, stage: 'review', day: 'Monday', initializedSchedule: true, baseSavedAt: previous.savedAt });
  const original = structuredClone(io.files);
  const originalSemester = store.read().semesters[0];
  io.events.length = 0;
  await scoped.timetable.save(edited);
  const committedSemester = store.read().semesters[0];
  const boundaries = io.events.length;
  assert.ok(io.events.includes(`write:semesters/${id}/attendance.json`));
  assert.ok(io.events.includes(`write:semesters/${id}/timetable.json`));
  for (const tear of [false, true]) {
    for (let at = 1; at <= boundaries; at++) {
      const interrupted = disk(original);
      const saving = createSemesterStorage({ backend: createFileStorage(interrupted), now: () => morning });
      await saving.prepare();
      interrupted.fail(at, tear);
      await saving.stores(id).timetable.save(edited).catch(() => {});
      // Restart on another installation with only the shared folder and journal.
      const copy = disk(interrupted.files);
      const recovery = createFileStorage(copy);
      await recovery.recover();
      const firstRecovery = structuredClone(copy.files);
      await recovery.recover();
      assert.deepEqual(copy.files, firstRecovery, 'Repeated recovery must be idempotent');
      const restarted = createSemesterStorage({ backend: recovery });
      await restarted.prepare();
      const saved = restarted.read().semesters[0];
      const removalCommitted = saved.timetable.days.Monday.length === 1;
      assert.deepEqual(saved, removalCommitted ? committedSemester : originalSemester, `boundary ${at}, torn: ${tear}`);
      const tuesday = new Date(2026, 11, 8, 8);
      const attendance = captureAttendanceHistory(saved.timetable, saved.attendance, tuesday, saved.tracking);
      assert.deepEqual(getHistoricalClasses(attendance, '2026-11-30'), getHistoricalClasses(originalSemester.attendance, '2026-11-30'));
      assert.deepEqual(getHistoricalClasses(attendance, '2026-12-07').map(item => item.entry.id), removalCommitted ? ['kept'] : [removed, 'kept']);
      assert.equal(computeSubjectStats(saved.timetable, attendance, 'subject-1', tuesday, tracking).total, removalCommitted ? 3 : 4);
      assert.ok(!Object.keys(copy.files).some(path => path.startsWith('transactions/')));
    }
  }
});

test('copying only shared files restores data on a new installation', async () => {
  const { io, repository } = await fixture();
  const id = repository.read().activeId;
  const scoped = repository.stores(id);
  const data = timetable();
  let attendance = captureAttendanceHistory(data, newAttendance('2026-12-07'), new Date(2026, 11, 7, 12));
  attendance = markClassAttendance(attendance, '2026-12-07', data.days.Monday[0].id, 'cancelled');
  await scoped.attendance.save(attendance);
  await scoped.saveSubjectSettings({ 'subject-1': { color: 'blue', minimumPercent: 80 } });
  await scoped.timetable.writeDraft({ data, stage: 'review', day: 'Tuesday', initializedSchedule: true, baseSavedAt: data.savedAt });
  await repository.rename(id, 'Semester हिन्दी ✨');
  const second = await repository.create('Second');
  await repository.activate(second);
  await repository.saveSettings({ theme: 'dark' });
  const copied = disk(io.files);
  const fresh = createSemesterStorage({ backend: createFileStorage(copied) });
  await fresh.prepare();
  assert.deepEqual(fresh.read(), repository.read());
});

test('every write and cleanup boundary preserves either the previous or committed dataset', async () => {
  const baseline = await fixture();
  const probe = disk(baseline.original);
  const store = createSemesterStorage({ backend: createFileStorage(probe) });
  await store.prepare();
  await store.rename(store.read().activeId, 'Changed');
  const boundaries = probe.events.length;
  assert.ok(boundaries > 8);
  for (let at = 1; at <= boundaries; at++) {
    const io = disk(baseline.original);
    const backend = createFileStorage(io);
    const repository = createSemesterStorage({ backend });
    await repository.prepare();
    io.fail(at);
    await repository.rename(repository.read().activeId, 'Changed').catch(() => {});
    io.resume();
    const restarted = createFileStorage(io);
    try { await restarted.load(); }
    catch (error) { assert.equal(error.code, 'RECOVERY_REQUIRED'); await restarted.recover(); }
    const restored = await parsePortableFiles(await restarted.load());
    assert.ok(['Semester 1', 'Changed'].includes(restored.semesters[0].name), `boundary ${at}`);
    assert.equal(restored.semesters[0].timetable.subjects[0].name, 'Original');
    assert.ok(!Object.keys(io.files).some(path => path.startsWith('transactions/')));
  }
});

test('interrupted rollback and cleanup can be recovered repeatedly', async () => {
  const { original } = await fixture();
  const broken = disk(original);
  const backend = createFileStorage(broken);
  const repository = createSemesterStorage({ backend });
  await repository.prepare();
  // Stage plan + before/after manifest/index, prepare, then interrupt active application.
  broken.fail(8);
  await repository.rename(repository.read().activeId, 'Changed').catch(() => {});
  const interrupted = structuredClone(broken.files);
  for (let at = 1; at <= 12; at++) {
    const io = disk(interrupted);
    const recovery = createFileStorage(io);
    io.fail(at);
    await recovery.recover().catch(() => {});
    io.resume();
    await createFileStorage(io).recover();
    assert.deepEqual(await parsePortableFiles(io.files), await parsePortableFiles(original));
  }
});

test('a torn prepared marker can roll back verified originals with explicit recovery', async () => {
  const { original } = await fixture();
  const io = disk(original);
  const backend = createFileStorage(io);
  const repository = createSemesterStorage({ backend });
  await repository.prepare();
  io.fail(8);
  await repository.rename(repository.read().activeId, 'Changed').catch(() => {});
  io.resume();
  const path = Object.keys(io.files).find(path => path.endsWith('/prepared.json'));
  assert.ok(path);
  io.files[path] = '{bad';
  const before = structuredClone(io.files);
  await createFileStorage(io).recover();
  assert.deepEqual(io.files, original);
});

test('unchanged domain documents are not rewritten during routine marking', async () => {
  const { io, repository } = await fixture();
  io.events.length = 0;
  await repository.rename(repository.read().activeId, 'Renamed');
  assert.ok(!io.events.some(event => event.includes('/timetable.json')));
});

test('unrelated saves reject external changes to the complete persisted dataset without writing', async t => {
  const mutations = {
    'checksum mismatch': (files, path) => { files[path] += ' '; },
    'same-size checksum mismatch': (files, path) => { files[path] = files[path].replace('Original', 'External'); },
    'invalid JSON': (files, path) => { files[path] = '{broken'; },
    'damaged UTF-8': (files, path) => { files[path] = '\u0000bunkish-invalid-utf8:/w=='; },
    'missing timetable': (files, path) => { delete files[path]; },
    'missing manifest': files => { delete files['manifest.json']; },
    'unexpected file': files => { files['unexpected.json'] = '{}'; },
    'same-count replacement': (files, path) => { files['external.json'] = files[path]; delete files[path]; },
    'changed manifest': files => { files['manifest.json'] += ' '; },
    'valid external revision': async files => {
      const data = await parsePortableFiles(files);
      data.semesters[0].name = 'External rename';
      data.revision = crypto.randomUUID();
      Object.assign(files, await createPortableFiles(data));
    },
  };
  for (const [name, modify] of Object.entries(mutations)) {
    await t.test(name, async () => {
      const { io, repository } = await fixture();
      const id = repository.read().activeId;
      await modify(io.files, `semesters/${id}/timetable.json`);
      const changed = structuredClone(io.files);
      io.events.length = 0;
      await assert.rejects(repository.rename(id, 'Unrelated rename'), /integrity|changed outside|checksum|missing|invalid/i, name);
      assert.deepEqual(io.files, changed, name);
      assert.deepEqual(io.events, [], 'No journal or active file may be written on failed validation');
      assert.equal(repository.connectionUnavailable, true);
      assert.throws(() => repository.read(), /unavailable|integrity/i);
      await assert.rejects(repository.rename(id, 'Retry'));
      assert.deepEqual(io.files, changed);
    });
  }
});

test('no-op saves also detect stale persisted data without creating a transaction', async () => {
  const { io, repository } = await fixture();
  const { id, name } = repository.read().semesters[0];
  io.files[`semesters/${id}/timetable.json`] += ' ';
  const changed = structuredClone(io.files);
  io.events.length = 0;
  await assert.rejects(repository.rename(id, name), /changed outside/);
  assert.equal(repository.connectionUnavailable, true);
  assert.deepEqual(io.files, changed);
  assert.deepEqual(io.events, []);
});

test('a failed native inventory read blocks cached data until explicit recovery validates the originals', async () => {
  const { io, repository, original } = await fixture();
  const id = repository.read().activeId;
  const apply = io.apply;
  io.apply = operation => {
    if (operation.inventory) throw Object.assign(new Error('Cannot read a dataset document'), { code: 'STORAGE_ERROR' });
    return apply(operation);
  };
  await assert.rejects(repository.rename(id, 'Unconfirmed'), /Cannot read/);
  assert.equal(repository.connectionUnavailable, true);
  assert.throws(() => repository.read(), /unavailable/);
  assert.ok(Object.keys(io.files).some(path => path.startsWith('transactions/')));
  await repository.recover();
  assert.equal(repository.connectionUnavailable, false);
  assert.deepEqual(io.files, original);
  assert.equal(repository.read().semesters[0].name, 'Semester 1');
});

test('external edits during staging or domain writes cannot produce a successful outcome or remove recovery material', async t => {
  for (const boundary of ['before apply', 'after apply']) {
    for (const mutation of ['modified', 'missing', 'unexpected']) {
      await t.test(`${boundary}: ${mutation}`, async () => {
        const { io, repository } = await fixture();
        const id = repository.read().activeId;
        const path = `semesters/${id}/timetable.json`;
        const apply = io.apply;
        let external;
        io.apply = async operation => {
          if (!operation.inventory) return apply(operation);
          const modify = () => {
            if (mutation === 'modified') io.files[path] += ' ';
            if (mutation === 'missing') delete io.files[path];
            if (mutation === 'unexpected') io.files['external.json'] = '{}';
            external = structuredClone(io.files);
          };
          if (boundary === 'before apply') modify();
          await apply(operation);
          if (boundary === 'after apply') modify();
        };
        await assert.rejects(repository.rename(id, 'Unrelated rename'), /changed outside/);
        assert.equal(repository.connectionUnavailable, true);
        assert.deepEqual(io.files, external);
        assert.ok(Object.keys(io.files).some(path => path.startsWith('transactions/')));
        assert.ok(!Object.keys(io.files).some(path => path.endsWith('/outcome.json')));
        await assert.rejects(createFileStorage(io).recover(), /checksum|missing|unreferenced/i);
        assert.deepEqual(io.files, external, 'Recovery cannot repair an unrelated external edit');
      });
    }
  }
});

test('a copied interrupted restoration can recover the complete original dataset without private state', async () => {
  const { original } = await fixture();
  const sourceIO = disk();
  const source = createSemesterStorage({ backend: createFileStorage(sourceIO) });
  await source.prepare();
  const second = await source.create('Portable');
  await source.activate(second);
  await source.stores(second).timetable.save(timetable('Replacement'));
  await source.saveSettings({ theme: 'dark' });
  const replacement = await source.exportPortableFiles();
  const probe = disk(original);
  const probing = createSemesterStorage({ backend: createFileStorage(probe) });
  await probing.prepare();
  await probing.restorePortableFiles(replacement, { confirmed: true });
  for (let at = 1; at <= probe.events.length; at++) {
    const io = disk(original);
    const store = createSemesterStorage({ backend: createFileStorage(io) });
    await store.prepare();
    io.fail(at);
    await store.restorePortableFiles(replacement, { confirmed: true }).catch(() => {});
    // Transfer all shared files to a different device, with no reference/cache retained.
    const copy = disk(io.files);
    await createFileStorage(copy).recover();
    const restored = await parsePortableFiles(copy.files);
    const originalData = await parsePortableFiles(original);
    assert.ok(JSON.stringify(restored.semesters) === JSON.stringify(originalData.semesters)
      || JSON.stringify(restored.semesters) === JSON.stringify(source.read().semesters), `restore boundary ${at}`);
    assert.deepEqual(sourceIO.files, replacement, 'Reading a backup never modifies its source');
  }
});

test('an externally changed file cannot be silently overwritten or promoted by a backup read', async () => {
  const { io, repository } = await fixture();
  const id = repository.read().activeId;
  io.files['manifest.json'] += ' ';
  await assert.rejects(repository.exportPortableFiles(), /changed outside/);
  assert.equal(repository.connectionUnavailable, true);
  await assert.rejects(repository.rename(id, 'Conflict'), /unavailable/);
});

test('malformed journal originals block recovery and preserve every byte', async () => {
  const { original } = await fixture();
  const io = disk(original);
  const store = createSemesterStorage({ backend: createFileStorage(io) });
  await store.prepare();
  io.fail(8);
  await store.rename(store.read().activeId, 'Changed').catch(() => {});
  io.resume();
  const path = Object.keys(io.files).find(path => path.includes('/before/'));
  io.files[path] = '{bad';
  const before = structuredClone(io.files);
  await assert.rejects(createFileStorage(io).recover(), /Damaged recovery original/);
  assert.deepEqual(io.files, before);
});

test('interruptions during first initialization remain recoverable without manufacturing a private dataset', async () => {
  const probe = disk();
  const store = createSemesterStorage({ backend: createFileStorage(probe) });
  await store.prepare();
  for (let at = 1; at <= probe.events.length; at++) {
    const io = disk();
    io.fail(at);
    await createSemesterStorage({ backend: createFileStorage(io) }).prepare().catch(() => {});
    const copy = disk(io.files);
    await createFileStorage(copy).recover();
    const reopened = createSemesterStorage({ backend: createFileStorage(copy) });
    await reopened.prepare();
    assert.equal(reopened.read().semesters.length, 1);
  }
});

test('a failed restore preserves a corrupt original byte-for-byte and permits a later retry', async () => {
  const { original: valid } = await fixture();
  const corrupt = { ...valid, 'manifest.json': '{malformed' };
  const probe = disk(corrupt);
  const probing = createSemesterStorage({ backend: createFileStorage(probe) });
  await probing.prepare().catch(() => {});
  await probing.restorePortableFiles(valid, { confirmed: true });
  for (let at = 1; at <= probe.events.length; at++) {
    const io = disk(corrupt);
    const store = createSemesterStorage({ backend: createFileStorage(io) });
    await assert.rejects(store.prepare());
    io.fail(at);
    await store.restorePortableFiles(valid, { confirmed: true }).catch(() => {});
    const copy = disk(io.files);
    await createFileStorage(copy).recover();
    if (copy.files['manifest.json'] === corrupt['manifest.json']) assert.deepEqual(copy.files, corrupt);
    else await parsePortableFiles(copy.files);
    const retry = createSemesterStorage({ backend: createFileStorage(copy) });
    await retry.prepare().catch(() => {});
    await retry.restorePortableFiles(valid, { confirmed: true });
    await parsePortableFiles(copy.files);
  }
});

test('short writes and torn JSON at every write boundary recover safely', async () => {
  const { original } = await fixture();
  const probe = disk(original);
  const store = createSemesterStorage({ backend: createFileStorage(probe) });
  await store.prepare();
  await store.rename(store.read().activeId, 'Changed');
  for (let at = 1; at <= probe.events.length; at++) {
    const io = disk(original);
    const current = createSemesterStorage({ backend: createFileStorage(io) });
    await current.prepare();
    io.fail(at, true);
    await current.rename(current.read().activeId, 'Changed').catch(() => {});
    const copy = disk(io.files);
    await createFileStorage(copy).recover();
    const restored = await parsePortableFiles(copy.files);
    assert.ok(['Semester 1', 'Changed'].includes(restored.semesters[0].name));
    assert.equal(restored.semesters[0].timetable.subjects[0].name, 'Original');
  }
});

test('opening a valid dataset and rejecting a nonempty foreign folder perform no writes', async () => {
  const { original } = await fixture();
  const valid = disk(original);
  await createSemesterStorage({ backend: createFileStorage(valid) }).prepare();
  assert.deepEqual(valid.events, []);
  const foreign = disk({ 'notes.json': '{"important":"keep"}' });
  await assert.rejects(createSemesterStorage({ backend: createFileStorage(foreign) }).prepare());
  assert.deepEqual(foreign.events, []);
  assert.deepEqual(foreign.files, { 'notes.json': '{"important":"keep"}' });
});

test('no-op mutations do not create a filesystem transaction', async () => {
  const { io, repository } = await fixture();
  io.events.length = 0;
  await repository.activate(repository.read().activeId);
  await repository.rename(repository.read().activeId, 'Semester 1');
  assert.deepEqual(io.events, []);
});

test('recovery does not overwrite an independent external edit after preparation', async () => {
  const { original } = await fixture();
  const io = disk(original);
  const store = createSemesterStorage({ backend: createFileStorage(io) });
  await store.prepare();
  io.fail(8);
  await store.rename(store.read().activeId, 'Changed').catch(() => {});
  io.resume();
  io.files['semesters/index.json'] = '{"external":"keep this"}';
  const before = structuredClone(io.files);
  await assert.rejects(createFileStorage(io).recover(), /externally modified/);
  assert.deepEqual(io.files, before);
});

test('recovery rechecks validated snapshots at rollback, outcome and cleanup boundaries', async () => {
  const { original } = await fixture();
  const interrupted = disk(original);
  const store = createSemesterStorage({ backend: createFileStorage(interrupted) });
  await store.prepare();
  interrupted.fail(8);
  await assert.rejects(store.rename(store.read().activeId, 'Changed'));
  interrupted.resume();
  const journal = Object.keys(interrupted.files).find(path => path.endsWith('/before/semesters/index.json'));
  assert.ok(journal);
  // Each apply is after candidate validation: rollback, terminal marker,
  // removal of originals, and finally removal of the terminal marker.
  for (const boundary of [1, 2, 3, 4]) {
    for (const target of ['semesters/index.json', 'manifest.json', ...(boundary <= 3 ? [journal] : [])]) {
      const io = disk(interrupted.files);
      const apply = io.apply;
      let calls = 0;
      let atConflict;
      io.apply = async operation => {
        assert.equal(operation.recovery, true, 'Recovery must enable the native mutation checks');
        assert.ok(Object.hasOwn(operation.checks, 'manifest.json'));
        if (++calls === boundary) {
          io.files[target] += ' ';
          atConflict = structuredClone(io.files);
        }
        return apply(operation);
      };
      const recovery = createRawFileStorage(io);
      await assert.rejects(recovery.recover(), /conflicting external edit/, `${boundary}: ${target}`);
      assert.deepEqual(io.files, atConflict, 'Conflict must not mutate files or remove any more recovery material');
      assert.equal(recovery.blocked, true);
      assert.ok(Object.keys(io.files).some(path => path.startsWith('transactions/')));
      if (boundary === 1) {
        await assert.rejects(recovery.recover(), /externally modified|Damaged/);
        assert.deepEqual(io.files, atConflict, 'Repeated recovery must preserve the same conflict');
      }
    }
  }
});

test('an external file created after validation cannot be removed by initialization rollback', async () => {
  const io = disk();
  const store = createSemesterStorage({ backend: createFileStorage(io) });
  io.fail(8);
  await assert.rejects(store.prepare());
  io.resume();
  const recovery = createRawFileStorage(io);
  let before;
  await assert.rejects(recovery.recover({ validate: async () => {
    io.files['manifest.json'] = '{"external":"keep"}';
    before = structuredClone(io.files);
  } }), /conflicting external edit/);
  assert.deepEqual(io.files, before);
  await assert.rejects(recovery.recover(), /externally modified/);
  assert.deepEqual(io.files, before);
});

test('a write split inside a UTF-8 character recovers from the exact shared originals', async () => {
  const { original } = await fixture();
  const io = disk(original);
  const store = createSemesterStorage({ backend: createFileStorage(io) });
  await store.prepare();
  io.fail(8);
  await store.rename(store.read().activeId, 'हिन्दी').catch(() => {});
  io.resume();
  const staged = Object.keys(io.files).find(path => path.endsWith('/after/semesters/index.json'));
  const text = io.files[staged];
  const prefix = text.slice(0, text.indexOf('ह'));
  const bytes = new Uint8Array([...new TextEncoder().encode(prefix), 0xe0]);
  io.files['semesters/index.json'] = '\u0000bunkish-invalid-utf8:' + Buffer.from(bytes).toString('base64');
  await createFileStorage(io).recover();
  assert.deepEqual(io.files, original);
});

test('a missing active file can be recovered from its verified original', async () => {
  const { original } = await fixture();
  const io = disk(original);
  const store = createSemesterStorage({ backend: createFileStorage(io) });
  await store.prepare();
  io.fail(8);
  await store.rename(store.read().activeId, 'Changed').catch(() => {});
  io.resume();
  delete io.files['semesters/index.json'];
  await createFileStorage(io).recover();
  assert.deepEqual(io.files, original);
});

test('routine attendance marking writes only attendance and the manifest', async () => {
  const { io, repository } = await fixture();
  const id = repository.read().activeId;
  const storage = repository.stores(id).attendance;
  const data = newAttendance('2026-12-07');
  await storage.save(data);
  io.events.length = 0;
  await storage.save(markClassAttendance(data, '2026-12-07', 'class', 'verified'));
  const writes = io.events.filter(event => event.startsWith('write:') && !event.startsWith('write:transactions/'));
  assert.deepEqual(writes.sort(), ['write:manifest.json', `write:semesters/${id}/attendance.json`].sort());
  assert.ok(!io.events.some(event => event.includes('timetable.json') || event.includes('subject-settings.json')));
});
