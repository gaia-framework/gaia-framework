import type { OperationBatch, RetryObserver } from '../../../../../shared/utils/diagnostics/RunOperations.js';

export type DeliveryObservation = 'submitted' | 'accepted' | 'uncertain' | 'superseded' | 'session_inactive'
  | 'playback_progress' | 'interrupted' | 'observation_replaced' | 'observation_expired' | 'session_ended';

/** Collect observations without delaying, approving or changing a Run. */
export interface RunDiagnosticSink extends RetryObserver {
  readonly enabled: boolean;
  submit(runId: string, batch: OperationBatch): void;
  voice(runId: string, status: DeliveryObservation, since?: Date): void;
}
