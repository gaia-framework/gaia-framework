import type {
  GoogleAccountDto,
  GoogleIntegrationService,
} from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import type {
  MicrosoftAccountDto,
  MicrosoftIntegrationService,
} from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import { key } from '../Binding.js';
import { SourceError } from '../SourceChecks.js';

export type OfficeAccount = GoogleAccountDto | MicrosoftAccountDto;

export type Office =
  | { provider: 'google'; client: Pick<GoogleIntegrationService, 'listAccounts' | 'execute'> }
  | { provider: 'microsoft'; client: Pick<MicrosoftIntegrationService, 'listAccounts' | 'execute'> };

export async function authorized(office: Office, userId: string, capability: string): Promise<OfficeAccount[]> {
  const result: { accounts: OfficeAccount[] } = await office.client.listAccounts(userId);
  return result.accounts.filter((account) => {
    const enabled: readonly string[] = account.enabledCapabilities;
    const granted: readonly string[] = account.grantedCapabilities;
    return (
      account.provider === office.provider &&
      account.status === 'connected' &&
      !(account.provider === 'google' && account.revocationPending) &&
      !account.reconnectRequired &&
      enabled.includes(capability) &&
      granted.includes(capability)
    );
  });
}

export async function verifyAccount(
  office: Office,
  userId: string,
  account: OfficeAccount,
  capability: string,
) {
  const expected = accountKey(account);
  const current = await authorized(office, userId, capability);
  if (!current.some((item) => accountKey(item) === expected)) throw new SourceError('blocked');
}

export function accountKey(account: OfficeAccount) {
  const tenant = account.provider === 'microsoft' ? account.tenantId : '';
  return key(account.provider, account.providerAccountId, account.providerAccountUsername, tenant);
}

export function allowedURL(raw: string | undefined, hosts: string[]): string | undefined {
  if (!raw || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.includes(url.hostname))
    return;
  return url.href;
}
