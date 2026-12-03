import { inject, injectable } from 'inversify';
import { RunRecoverySnapshotService } from '../../../../domain/services/runs/RunRecoverySnapshotService.js';
import { RunRecoverySnapshot } from '../../../../domain/models/runs/RunRecoverySnapshot.js';
import { Run } from '../../../../domain/models/runs/Run.js';
import type { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import { RunEventRepository } from '../../../../domain/ports/repositories/runs/RunEventRepository.js';
import CoreTypes from '../../../di/types.js';
import {
  buildRunRecoverySnapshotFromProjection,
  createBaseRunRecoveryProjection,
  foldRunRecoveryProjection,
} from '../../../../domain/services/runs/RunRecoveryProjectionSupport.js';

@injectable()
export class EventSourcedRunRecoverySnapshotService implements RunRecoverySnapshotService {
  constructor(
    @inject(CoreTypes.RunEventRepository)
    private readonly runEventRepository: RunEventRepository,
  ) {}

  async getSnapshot(run: Run): Promise<RunRecoverySnapshot> {
    return (await this.getReplayResult(run)).snapshot;
  }

  async getReplayResult(run: Run, retainedEvents?: readonly RunEvent[]): Promise<{ snapshot: RunRecoverySnapshot; hasSequenceGaps: boolean }> {
    const events = retainedEvents ?? await this.runEventRepository.list(run.id);

    let projection = createBaseRunRecoveryProjection(run);
    let hasSequenceGaps = false;

    for (const event of events) {
      if (event.sequence !== projection.latestSequence + 1) {
        hasSequenceGaps = true;
        // An active cursor must not hide a lower event that has not committed yet.
        if (run.status === 'queued' || run.status === 'running') break;
      }

      projection = foldRunRecoveryProjection(projection, run, event);
    }

    return { snapshot: buildRunRecoverySnapshotFromProjection(projection), hasSequenceGaps };
  }
}
