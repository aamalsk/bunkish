import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';

// Event-loop turns have no fixed duration: a busy crypto worker can still be
// pending after hundreds of turns. Bound the wait by elapsed time instead.
// Native timers and a monotonic clock also work when app timers/Date are mocked.
export async function until(condition, { timeout = 5000 } = {}) {
  const deadline = performance.now() + timeout;
  while (!condition()) {
    if (performance.now() >= deadline) throw new Error('App transition did not complete');
    await setImmediate();
  }
}
