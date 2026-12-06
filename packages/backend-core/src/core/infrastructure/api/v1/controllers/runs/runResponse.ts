import type { Run } from '../../../../../domain/models/runs/Run.js';

/** V1 clients decode a closed origin enum. Watcher provenance travels in its own fields. */
export function runResponse(run: Run) {
  return run.origin === 'watcher' ? { ...run, origin: null } : run;
}
