import type { Assignment } from '../../domain/Assignment.js';
import type { Draft, Destination, State, Objective } from './Contract.js';

export interface RecordState {
  planning?: Omit<NonNullable<State['planning']>, 'limit'>;
  planGoalDigest?: string;
  manualSuccessorId?: string;
  revision: number;
  since?: string;
  alerts: State['alerts'];
  alertsSince?: string;
  learnSince?: string;
  forgotten: string[];
  dismissedAdvice?: string[];
  goals: Objective[];
  routines: Array<State['routines'][number] & { source: string }>;
  plan?: Draft;
  routineId?: string;
}

export interface Archive {
  routineId: string;
  before?: import('./Routine.js').Snapshot;
}
export interface Repository {
  history?(
    owner: string,
    scope: Destination,
    routineIds: string[],
  ): Promise<Map<string, import('./Routine.js').Snapshot>>;
  snapshot?(
    owner: string,
    scope: Destination,
    routineId: string,
    version: number,
  ): Promise<import('./Routine.js').Snapshot | undefined>;
  offer(userId: string, offerId: string, seal: string, expires: number): Promise<void>;
  consume(userId: string, offerId: string, seal: string, now: number): Promise<boolean>;
  read(owner: string, scope: Destination): Promise<RecordState>;
  save(
    owner: string,
    scope: Destination,
    value: RecordState,
    proposal?: Assignment,
    archive?: Archive,
  ): Promise<boolean>;
}
export function matches(scope: Destination, a: Destination) {
  return scope.projectId === a.projectId && scope.assistantId === a.assistantId;
}
