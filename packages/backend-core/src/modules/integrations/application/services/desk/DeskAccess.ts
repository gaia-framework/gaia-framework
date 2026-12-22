import { ConfirmationAuthorizationError, ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import { inject, injectable } from 'inversify';
import type { GoogleCapability } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import type { MicrosoftCapability } from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import { GoogleIntegrationAppService } from '../google/GoogleIntegrationAppService.js';
import { MicrosoftIntegrationAppService } from '../microsoft/MicrosoftIntegrationAppService.js';
import { IntegrationTypes } from '../../../infrastructure/di/types.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { compareDeskIds, type DeskInput } from '../../../domain/models/Desk.js';

type Permission = GoogleCapability | MicrosoftCapability;

interface Access {
  token: string;
  sender: string;
  verify: () => Promise<void>;
  // Microsoft cache leases expire after use. Recheck policy without reacquiring the lease.
  verifyGrant?: () => Promise<void>;
  reject?: (error: unknown) => Promise<never>;
}

export type ContactAccounts = ReadonlyMap<string, Access>;

// Tag a definitive Graph rejection while the failing account still owns its lease.
// The outer sender must never consume a nested contact account's rejection.
async function rejectGraph(error: unknown, markReconnect: () => Promise<void>): Promise<never> {
  if (error instanceof ConfirmationAuthorizationError) {
    await markReconnect();
    // Consume the authentication signal here, before unwinding nested leases.
    throw new AppError(502, error.message, { cause: error });
  }
  if (!(error instanceof ExternalProviderRejection) || error.statusCode !== 401) throw error;
  await markReconnect();
  throw new ExternalProviderRejection(403, 'Reconnect the selected Microsoft account.', 'desk_reconnect_required');
}

// A reconnect error must only invalidate the account whose lease produced it.
function isolateReconnect(error: unknown): never {
  if (error instanceof AppError && error.code === 'microsoft_reconnect_required')
    throw new AppError(403, 'Reconnect the selected Microsoft account.', { code: 'desk_reconnect_required' });

  throw error;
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
    required: Permission[],
    work: (access: Access) => Promise<T>,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const id = target.providerAccountId;
    if (!id || !required.length) throw new AppError(403, 'No connected account selected.');
    if (target.provider === 'google') {
      const check = (permission: Permission) =>
        this.google.authorizedCredential(userId, permission as GoogleCapability, id);
      const account = await check(required[0]);
      const sender = String(account.metadata?.email || account.providerAccountUsername);
      const verify = async () => {
        for (const permission of required) {
          const current = await check(permission);
          if (current.id !== account.id || current.providerAccountId !== id || current.userId !== userId
            || (current.metadata?.email || current.providerAccountUsername) !== sender)
            throw new AppError(409, 'The Google account changed. Review this action again.');
        }
      };
      await verify();

      return this.google.withAuthorization(account, token =>
        work({ token, sender, verify }));
    }

    if (target.provider !== 'microsoft') throw new AppError(403, 'No connected account selected.');

    const [first, ...additional] = required as MicrosoftCapability[];

    return this.microsoft.withAccess(userId, id, first, async (token, account, verify, markReconnect) => {
      await verify();
      const reject = (error: unknown) => rejectGraph(error, markReconnect);
      const verifyGrant = async () => {
        const current = await this.microsoft.authorizedAccount(userId, first, id, additional).catch(isolateReconnect);
        if (current.version !== account.version || current.username !== account.username
          || current.homeAccountId !== account.homeAccountId || current.tenantId !== account.tenantId)
          throw new AppError(409, 'The Microsoft account changed. Review this action again.');
      };

      return work({ token, sender: account.username, verify, verifyGrant, reject }).catch(reject);
    }, signal, additional);
  }
}

// MSAL cache leases are exclusive. Hold each account once, in a stable order even
// when two messages use one another's sending accounts as contact sources.
export function withDeskDispatch<T>(
  access: DeskAccess,
  userId: string,
  input: DeskInput,
  required: Permission[],
  signal: AbortSignal,
  work: (sender: Access, contacts?: ContactAccounts) => Promise<T>,
): Promise<T> {
  const contacts = new Set(input.recipientSources
    ?.filter(source => source.provider === 'microsoft')
    .map(source => source.providerAccountId!));
  if (input.provider !== 'microsoft' || !contacts.size)
    return access.use(userId, input, required, work, signal);

  const senderId = input.providerAccountId!;
  const accounts = [...new Set([senderId, ...contacts])].sort(compareDeskIds);
  const held = new Map<string, Access>();

  async function acquire(index: number): Promise<T> {
    if (index === accounts.length) {
      const verify = async () => {
        for (const account of held.values()) await account.verify().catch(isolateReconnect);
      };
      const sender = held.get(senderId)!;

      return work({ ...sender, verify }, held).catch(sender.reject);
    }
    const id = accounts[index];
    const grants = id === senderId ? [...required] : [];
    if (contacts.has(id)) grants.push('contacts.read');

    return access.use(userId, { provider: 'microsoft', providerAccountId: id }, grants, account => {
      held.set(id, account);

      return acquire(index + 1).catch(isolateReconnect);
    }, signal);
  }

  return acquire(0);
}
