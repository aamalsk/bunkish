import { digest, json, parsePortableFiles, validatePortableInventory, contentBytes, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES } from './portable-storage.js';
import { newId } from '../timetable/model.js';

const PREFIX = 'transactions/';
const activeFiles = files => Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith(PREFIX)));
const hash = text => text === null ? null : digest(text);
const differs = (before, after) => Object.keys({ ...before, ...after }).some(path => before[path] !== after[path]);
const integrityError = error => Object.assign(new Error(`Dataset integrity check failed. ${error.message} Existing files were preserved. Open Settings to reconnect or use recovery options.`), { code: error.code || 'DATASET_INTEGRITY', integrityFailure: true });

function storageEntries(paths) {
  const entries = new Set();
  for (const path of paths) {
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) entries.add(parts.slice(0, i).join('/'));
  }
  return entries.size;
}
function checkTransactionCapacity(before, next, journal, nativeEntries) {
  // Match BackupArchive's native read limits. Reserve the union of both active
  // trees plus the entire journal, including markers needed by rollback/cleanup.
  // This also covers empty old directories retained until a native batch ends.
  const paths = new Set([...Object.keys(before), ...Object.keys(next), ...Object.keys(journal)]);
  // Native enumeration also sees pre-existing empty directories.
  const extraEntries = Math.max(0, (nativeEntries ?? 0) - storageEntries(Object.keys(before)));
  if (storageEntries(paths) + extraEntries > MAX_FILES * 8 + 8) {
    throw new Error('The transaction exceeds the supported storage capacity. Existing files were preserved.');
  }
  let total = 0;
  for (const path of paths) {
    const bytes = Math.max(...[before[path], next[path], journal[path]].map(value => value === undefined ? 0 : contentBytes(value).length));
    total += bytes;
    if (bytes > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES * 4 + MAX_FILE_BYTES * 3) {
      throw new Error('The transaction exceeds the supported storage capacity. Existing files were preserved.');
    }
  }
}

// io.apply must durably write/close/read back every write, and compare checks before mutation.
// Recovery also requests checks at each native mutation and after the batch;
// SAF checks and writes are separate operations, not an atomic compare-and-write.
// All recovery material is in the shared tree, never a private authoritative database.
export function createFileStorage(io) {
  let files;
  let blocked = false;
  async function load() {
    files = await io.read();
    blocked = Object.keys(files).some(path => path.startsWith(PREFIX));
    if (blocked) throw Object.assign(new Error('An interrupted storage operation needs recovery. Existing files were preserved.'), { code: 'RECOVERY_REQUIRED' });
    return activeFiles(files);
  }
  async function cleanup(prefix, outcome, checkFiles = false) {
    const remaining = Object.keys(files).filter(path => path.startsWith(prefix) && path !== prefix + 'outcome.json');
    const checks = () => checkFiles ? { ...files, 'manifest.json': files['manifest.json'] ?? null } : {};
    await io.apply({ recovery: checkFiles, checks: checks(), removes: remaining });
    for (const path of remaining) delete files[path];
    // A terminal outcome survives partial cleanup; it is always removed last.
    await io.apply({ recovery: checkFiles, checks: { ...checks(), [prefix + 'outcome.json']: outcome }, removes: [prefix + 'outcome.json'] });
    delete files[prefix + 'outcome.json'];
  }
  async function commit(next, { originalValid = true } = {}) {
    if (!files) await load();
    if (blocked) throw new Error('Recover the interrupted operation before saving again.');
    try {
      // Read the authoritative tree, including unchanged documents and new paths.
      // Never adopt external edits into the cache or regenerate their checksums.
      const persisted = await io.read();
      if (originalValid && Object.keys(persisted).length) await validatePortableInventory(persisted);
      if (differs(files, persisted)) throw new Error('Storage files changed outside Bunkish.');
    } catch (error) { blocked = true; throw integrityError(error); }
    const before = activeFiles(files);
    const changed = [...new Set([...Object.keys(before), ...Object.keys(next)])].filter(path => before[path] !== next[path]);
    if (!changed.length) return {};
    if (changed.some(path => !/^(manifest\.json|app-settings\.json|semesters\/(index\.json|[a-f0-9-]{36}\/(timetable|attendance|draft|subject-settings)\.json))$/.test(path))) throw new Error('Unknown storage paths were preserved. Select a dedicated Bunkish dataset folder.');
    const prefix = `${PREFIX}${newId()}/`;
    const entries = {};
    const staged = {};
    for (const path of changed) {
      const old = before[path] ?? null;
      const value = next[path] ?? null;
      entries[path] = { before: await hash(old), after: await hash(value) };
      if (old !== null) staged[prefix + 'before/' + path] = old;
      if (value !== null) staged[prefix + 'after/' + path] = value;
    }
    const plan = json({ schemaVersion: 1, originalValid, entries });
    staged[prefix + 'plan.json'] = plan;
    const seal = json({ sha256: await digest(plan) });
    const outcome = json({ state: 'committed', manifest: await hash(next['manifest.json'] ?? null) });
    // Rollback's terminal marker is longer than the successful outcome.
    const recoveryOutcome = json({ state: 'rolledBack', originalValid: false, manifest: await hash(before['manifest.json'] ?? next['manifest.json'] ?? null) });
    checkTransactionCapacity(before, next, { ...staged, [prefix + 'prepared.json']: seal, [prefix + 'outcome.json']: recoveryOutcome }, io.entryCount);
    blocked = true;
    let activeAttempted = false;
    try {
      const checks = Object.fromEntries(changed.map(path => [path, before[path] ?? null]));
      // Check the root manifest even when only preparing a deletion/recovery operation.
      checks['manifest.json'] = before['manifest.json'] ?? null;
      await io.apply({ checks, writes: staged });
      Object.assign(files, staged);
      await io.apply({ writes: { [prefix + 'prepared.json']: seal } });
      files[prefix + 'prepared.json'] = seal;
      const writes = Object.fromEntries(changed.filter(path => next[path] !== undefined).map(path => [path, next[path]]));
      const removes = changed.filter(path => next[path] === undefined);
      // Native apply writes manifest.json last, after all domain documents.
      const inventory = { ...files, ...Object.fromEntries(changed.filter(path => before[path] === undefined).map(path => [path, null])) };
      activeAttempted = true;
      await io.apply({ inventory: true, checks: inventory, writes, removes });
      Object.assign(files, writes);
      for (const path of removes) delete files[path];
      // Do not publish a successful outcome or discard recovery originals if an
      // unchanged document changed while the transaction was being applied.
      const persisted = await io.read();
      if (differs(files, persisted)) throw integrityError(new Error('Storage files changed outside Bunkish during the save.'));
      await validatePortableInventory(activeFiles(persisted));
      await io.apply({ writes: { [prefix + 'outcome.json']: outcome } });
      files[prefix + 'outcome.json'] = outcome;
    } catch (error) {
      // A lost response may follow an actual commit. Reload before any retry; never guess.
      throw Object.assign(new Error(`${error.message} Changes are not confirmed saved. Reconnect storage to recover before retrying.`), { code: error.code || 'RECOVERY_REQUIRED', integrityFailure: error.integrityFailure || activeAttempted });
    }
    try { await cleanup(prefix, outcome); blocked = false; return {}; }
    catch { return { warning: 'Data was saved, but transaction cleanup needs recovery before another save.' }; }
  }
  async function recover({ validate = async () => {} } = {}) {
    files = await io.read();
    blocked = Object.keys(files).some(path => path.startsWith(PREFIX));
    const paths = Object.keys(files).filter(path => path.startsWith(PREFIX));
    if (!paths.length) { await validate(activeFiles(files)); return activeFiles(files); }
    // Recheck every observed document at the native mutation boundary, including
    // journal originals. Hash verification alone leaves a read/write race.
    const apply = ({ writes = {}, removes = [] }) => io.apply({
      recovery: true,
      checks: { ...Object.fromEntries([...Object.keys(writes), ...removes].map(path => [path, null])), ...files, 'manifest.json': files['manifest.json'] ?? null },
      writes, removes,
    });
    const prefixes = new Set(paths.map(path => path.split('/').slice(0, 2).join('/') + '/'));
    if (prefixes.size !== 1) throw new Error('Multiple or invalid recovery journals. Files were preserved.');
    const prefix = [...prefixes][0];
    if (!/^transactions\/[a-f0-9-]{36}\/$/.test(prefix)) throw new Error('Invalid recovery path.');
    const outcomeText = files[prefix + 'outcome.json'];
    let outcome;
    if (outcomeText !== undefined) {
      try { outcome = JSON.parse(outcomeText); } catch { /* Torn marker: verified originals are still recoverable with explicit consent. */ }
    }
    if (outcome) {
      if (!['committed', 'rolledBack'].includes(outcome.state) || outcome.manifest !== await hash(files['manifest.json'] ?? null)) throw new Error('Damaged recovery outcome. Files were preserved.');
      const current = activeFiles(files);
      if (Object.keys(current).length && outcome.originalValid !== false) await parsePortableFiles(current);
      await validate(current);
      await cleanup(prefix, outcomeText, true);
    } else {
      const prepared = files[prefix + 'prepared.json'];
      let originalValid = true;
      if (prepared !== undefined) {
        const planText = files[prefix + 'plan.json'];
        let seal;
        try { seal = JSON.parse(prepared); } catch { /* A torn preparation marker cannot publish data. */ }
        if (seal && seal.sha256 !== await digest(planText)) throw new Error('Damaged recovery journal. Files were preserved.');
        const plan = JSON.parse(planText);
        if (plan.schemaVersion !== 1 || typeof plan.originalValid !== 'boolean' || !plan.entries || typeof plan.entries !== 'object' || Array.isArray(plan.entries)) throw new Error('Invalid recovery plan.');
        originalValid = plan.originalValid !== false;
        const candidate = activeFiles(files);
        const writes = {};
        const removes = [];
        for (const [path, entry] of Object.entries(plan.entries)) {
          if (!/^(manifest\.json|app-settings\.json|semesters\/(index\.json|[a-f0-9-]{36}\/(timetable|attendance|draft|subject-settings)\.json))$/.test(path)) throw new Error('Unsafe recovery path.');
          const current = files[path] ?? null;
          const currentHash = await hash(current);
          if (currentHash !== entry.before && currentHash !== entry.after) {
            // A truncating write (including an interrupted rollback) can leave only
            // a prefix. Anything else may be an independent external edit.
            const bytes = current === null ? null : contentBytes(current);
            const staged = [files[prefix + 'before/' + path], files[prefix + 'after/' + path]].filter(value => typeof value === 'string');
            const interrupted = current === null || (bytes && staged.some(value => {
              const candidate = contentBytes(value);
              return bytes.length < candidate.length && bytes.every((byte, index) => candidate[index] === byte);
            }));
            if (!interrupted) throw Object.assign(new Error(`Recovery conflicts with an externally modified file: ${path}. Keep the folder and its transaction files. Close other editors before reconnecting and retrying.`), { code: 'RECOVERY_CONFLICT' });
          }
          if (entry.before === null) { delete candidate[path]; removes.push(path); }
          else {
            const text = files[prefix + 'before/' + path];
            if (typeof text !== 'string' || await digest(text) !== entry.before) throw new Error(`Damaged recovery original: ${path}`);
            candidate[path] = writes[path] = text;
          }
        }
        // Never replay an invalid dataset. An empty candidate is interrupted first setup.
        if (Object.keys(candidate).length && originalValid) await parsePortableFiles(candidate);
        await validate(candidate);
        if (!seal && !originalValid) {
          // With a torn preparation marker, an already-corrupt original may only
          // be retained byte-for-byte; never reconstruct it from unsealed metadata.
          for (const [path, entry] of Object.entries(plan.entries)) {
            if (await hash(files[path] ?? null) !== entry.before) throw new Error('Damaged recovery journal. Files were preserved.');
          }
        } else await apply({ writes, removes });
        Object.assign(files, writes);
        for (const path of removes) delete files[path];
      } else {
        // No prepared marker means the protocol never touched active files.
        const current = activeFiles(files);
        if (Object.keys(current).length) {
          try { await parsePortableFiles(current); } catch { originalValid = false; }
        }
        await validate(current);
      }
      const terminal = json({ state: 'rolledBack', originalValid, manifest: await hash(files['manifest.json'] ?? null) });
      await apply({ writes: { [prefix + 'outcome.json']: terminal } });
      files[prefix + 'outcome.json'] = terminal;
      await cleanup(prefix, terminal, true);
    }
    blocked = false;
    return activeFiles(files);
  }
  return { load, commit, recover, async snapshot() {
    if (blocked) throw new Error('Recover the interrupted operation before creating a backup or switching folders.');
    const snapshot = await io.read();
    if (Object.keys(snapshot).some(path => path.startsWith(PREFIX))) throw new Error('Recover the pending operation before creating a backup.');
    if (files && Object.keys({ ...files, ...snapshot }).some(path => files[path] !== snapshot[path])) throw new Error('Storage files changed outside Bunkish. Reconnect before continuing.');
    return snapshot;
  }, get blocked() { return blocked; } };
}
