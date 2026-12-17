import type { Assignment } from '../../domain/Assignment.js';
import type { Destination, State } from './Contract.js';
import type { RecordState, Repository } from './Repository.js';

type Execution = NonNullable<State['routines'][number]['executions']>[number];

// Only observe assignments already authorized for the current briefing.
// Never query a second, less restricted history feed or persist this projection.
export function routineLibrary(routines: RecordState['routines'], planning: boolean) {
  const sources = new Map(routines.map((r) => [r.id, r.source]));
  const recent = new Map<string, Execution[]>();
  return {
    observe(a: Assignment) {
      if (!planning || !a.routine || a.continuation?.origin !== 'routine') return;
      const { id, version } = a.routine;
      if (sources.get(id) !== a.continuation.id) return;
      const list = recent.get(id) ?? [];
      list.push({
        assignmentId: a.id,
        title: a.objective,
        version,
        status: a.status,
        updatedAt: a.updatedAt,
      });
      list.sort(
        (x, y) => y.updatedAt.localeCompare(x.updatedAt) || x.assignmentId.localeCompare(y.assignmentId),
      );
      list.splice(5);
      recent.set(id, list);
    },
    async read(visible: Set<string>, store: Repository, owner: string, scope: Destination) {
      const library = routines.filter((r) => visible.has(r.source));
      const ids = library.filter((r) => r.history?.length).map((r) => r.id);
      const versions = planning && ids.length ? await store.history?.(owner, scope, ids) : undefined;
      return library.map(({ source: _source, ...routine }) => {
        const executions = recent.get(routine.id);
        if (executions) routine.executions = executions;
        if (versions && routine.history) {
          routine.history = routine.history.map((v) => {
            const snapshot = versions.get(routine.id + ':' + v.version);
            if (!snapshot || snapshot.version !== v.version) return v;
            return { ...v, enabled: snapshot.enabled, parameters: snapshot.parameters };
          });
        }
        return routine;
      });
    },
  };
}
