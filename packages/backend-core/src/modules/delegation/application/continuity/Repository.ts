import type { Assignment } from '../../domain/Assignment.js';
import type { Draft, Destination, State, Objective } from './Contract.js';

export interface RecordState {
  revision: number;
  since?: string;
  alerts: State['alerts'];
  alertsSince?: string;
  learnSince?: string;
  forgotten: string[];
  goals: Objective[];
  routines: Array<State['routines'][number] & { source: string }>;
  plan?: Draft;
  routineId?: string;
}

export interface Repository {
  offer(userId: string, offerId: string, seal: string, expires: number): Promise<void>;
  consume(userId: string, offerId: string, seal: string, now: number): Promise<boolean>;
  read(owner: string, scope: Destination): Promise<RecordState>;
  save(owner: string, scope: Destination, value: RecordState, proposal?: Assignment): Promise<boolean>;
}
export function matches(scope: Destination, a: Destination) {
  return scope.projectId === a.projectId && scope.assistantId === a.assistantId;
}
