import { inject, injectable } from 'inversify';
import { RunRecoveryProjection } from '../../../../domain/models/runs/RunRecoveryProjection.js';
import { RunRecoveryProjectionRepository } from '../../../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js';
import { RunRecoveryProjectionDao } from '../../dao/RunRecoveryProjectionDao.js';
import CoreTypes from '../../../di/types.js';

@injectable()
export class RunRecoveryProjectionRepositoryImpl implements RunRecoveryProjectionRepository {
  constructor(
    @inject(CoreTypes.RunRecoveryProjectionDao)
    private readonly runRecoveryProjectionDao: RunRecoveryProjectionDao,
  ) {}

  getByRunId(runId: string): Promise<RunRecoveryProjection | null> {
    return this.runRecoveryProjectionDao.getByRunId(runId);
  }

  saveIfSequenceAdvances(projection: RunRecoveryProjection): Promise<boolean> {
    return this.runRecoveryProjectionDao.saveIfSequenceAdvances(projection);
  }

  saveIfSequenceIsCurrentOrNewer(projection: RunRecoveryProjection): Promise<boolean> {
    return this.runRecoveryProjectionDao.saveIfSequenceIsCurrentOrNewer(projection);
  }

  deleteTerminalProjectionsOlderThan(cutoff: Date, limit: number): Promise<number> {
    return this.runRecoveryProjectionDao.deleteTerminalProjectionsOlderThan(cutoff, limit);
  }
}