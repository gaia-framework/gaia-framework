import { requireWorkspaceRead } from '../../../../../shared/integrations/WorkspaceReadPolicy.js';
import { inject, injectable } from 'inversify';
import { IntegrationTypes } from '../../../infrastructure/di/types.js';
import type {
  MicrosoftIntegrationService,
  MicrosoftOperation,
  MicrosoftService,
} from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import type { ExternalOperationContext } from '../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { MicrosoftIntegrationAppService } from './MicrosoftIntegrationAppService.js';
import { MicrosoftWorkspaceOperations } from './MicrosoftWorkspaceOperations.js';
import { MicrosoftMailSendService } from './outlook/MicrosoftMailSendService.js';

@injectable()
export class MicrosoftIntegrationServiceImpl implements MicrosoftIntegrationService {
  constructor(
    @inject(IntegrationTypes.MicrosoftIntegrationAppService)
    private readonly accounts: MicrosoftIntegrationAppService,
    @inject(IntegrationTypes.MicrosoftWorkspaceOperations)
    private readonly operations: MicrosoftWorkspaceOperations,
    @inject(IntegrationTypes.MicrosoftMailSendService)
    private readonly mail: MicrosoftMailSendService,
  ) {}

  availableCapabilities(userId: string) {
    return this.accounts.availableCapabilities(userId);
  }

  listAccounts(userId: string) {
    return this.accounts.listAccounts(userId);
  }

  disconnect(userId: string, accountId: string) {
    return this.accounts.disconnect(userId, accountId);
  }

  disconnectAll(userId: string) {
    return this.accounts.disconnectAll(userId);
  }

  setDefault(userId: string, service: MicrosoftService, accountId: string) {
    return this.accounts.setDefault(userId, service, accountId);
  }

  prepareSend(userId: string, args: Record<string, unknown>) {
    return this.mail.prepareSend(userId, args);
  }

  prepareRead(
    userId: string,
    operation: Exclude<MicrosoftOperation, 'outlook.send'>,
    args: Record<string, unknown>,
  ) {
    return this.operations.prepareRead(userId, requireWorkspaceRead(operation), args);
  }

  execute(
    userId: string,
    operation: MicrosoftOperation,
    args: Record<string, unknown>,
    context?: ExternalOperationContext,
    abortSignal?: AbortSignal,
  ) {
    return operation === 'outlook.send'
      ? this.mail.send(userId, args, context)
      : this.operations.execute(userId, requireWorkspaceRead(operation), args, abortSignal);
  }
}
