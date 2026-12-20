import { inject, injectable } from 'inversify';
import type { GoogleCapability } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import type { MicrosoftCapability } from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import { GoogleIntegrationAppService } from '../google/GoogleIntegrationAppService.js';
import { MicrosoftIntegrationAppService } from '../microsoft/MicrosoftIntegrationAppService.js';
import { IntegrationTypes } from '../../../infrastructure/di/types.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { DeskInput } from '../../../domain/models/Desk.js';

interface Access {
  token: string;
  sender: string;
  verify: () => Promise<void>;
}

@injectable()
export class DeskAccess {
  constructor(
    @inject(IntegrationTypes.GoogleIntegrationAppService) private readonly google: GoogleIntegrationAppService,
    @inject(IntegrationTypes.MicrosoftIntegrationAppService) private readonly microsoft: MicrosoftIntegrationAppService,
  ) {}

  async use<T>(
    userId: string,
    target: Pick<DeskInput, 'provider' | 'providerAccountId'>,
    required: (GoogleCapability | MicrosoftCapability)[],
    work: (access: Access) => Promise<T>,
  ) {
    const id = target.providerAccountId;
    if (!id || !required.length) throw new AppError(403, 'No connected account selected.');
    if (target.provider === 'google') {
      const check = (permission: GoogleCapability | MicrosoftCapability) =>
        this.google.authorizedCredential(userId, permission as GoogleCapability, id);
      const account = await check(required[0]);
      const verify = async () => {
        for (const permission of required) await check(permission);
      };
      await verify();

      return this.google.withAuthorization(account, token =>
        work({ token, sender: String(account.metadata?.email || account.providerAccountUsername), verify }));
    }

    if (target.provider !== 'microsoft') throw new AppError(403, 'No connected account selected.');

    return this.microsoft.withAccess(userId, id, required[0] as MicrosoftCapability, async (token, account, assert) => {
      const verify = async () => {
        await assert();
        for (const permission of required.slice(1))
          await this.microsoft.authorizedAccount(userId, permission as MicrosoftCapability, id);
      };
      await verify();

      return work({ token, sender: account.username, verify });
    });
  }
}
