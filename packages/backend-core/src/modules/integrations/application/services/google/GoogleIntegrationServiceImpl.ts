import { requireWorkspaceRead } from '../../../../../shared/integrations/WorkspaceReadPolicy.js';
import { inject, injectable } from 'inversify';
import { IntegrationTypes } from '../../../infrastructure/di/types.js';
import type {
  GoogleIntegrationService,
  GoogleOperation,
  GoogleOperationContext,
  GoogleService
} from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import { GoogleIntegrationAppService } from './GoogleIntegrationAppService.js';
import { GoogleWorkspaceOperations } from './GoogleWorkspaceOperations.js';
import { GoogleMailSendService } from './gmail/GoogleMailSendService.js';

@injectable()
export class GoogleIntegrationServiceImpl implements GoogleIntegrationService {
  constructor(
    @inject(IntegrationTypes.GoogleIntegrationAppService) private readonly accounts: GoogleIntegrationAppService,
    @inject(IntegrationTypes.GoogleWorkspaceOperations) private readonly operations: GoogleWorkspaceOperations,
    @inject(IntegrationTypes.GoogleMailSendService) private readonly mail: GoogleMailSendService,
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

  setDefault(userId: string, service: GoogleService, accountId: string) {
    return this.accounts.setDefault(userId, service, accountId);
  }

  prepareSend(userId: string, args: Record<string, unknown>) {
    return this.mail.prepareSend(userId, args);
  }

  prepareRead(userId: string, operation: Exclude<GoogleOperation, 'gmail.send'>, args: Record<string, unknown>) {
    return this.operations.prepareRead(userId, requireWorkspaceRead(operation), args);
  }

  execute(userId: string, operation: GoogleOperation, args: Record<string, unknown>, context?: GoogleOperationContext) {
    return operation === 'gmail.send' ? this.mail.send(userId, args, context) : this.operations.execute(userId, requireWorkspaceRead(operation), args);
  }
}
