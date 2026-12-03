import { inject, injectable } from 'inversify';
import { UserService } from '../../domain/services/UserService.js';
import UserTypes from '../di/types.js';
import { MaintenanceTask, MaintenanceTaskContext, MaintenanceTaskResult } from '../../../../shared/runtime/maintenance/MaintenanceTask.js';

@injectable()
export class AccountAccessRecoveryEffectMaintenanceTask implements MaintenanceTask {
  readonly name = 'users.account-access-recovery-effects';
  readonly enabled = true;

  constructor(
    @inject(UserTypes.UserService) private readonly userService: UserService,
  ) {}

  async run(context: MaintenanceTaskContext): Promise<MaintenanceTaskResult> {
    const processed = await this.userService.processAccountAccessRecoveryEffects(100, context.abortSignal);
    return {
      summary: 'Processed durable account access recovery effects',
      details: { processed },
    };
  }
}
