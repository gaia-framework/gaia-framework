import type { GoogleAccountDto } from '../../../../shared/integrations/google/GoogleIntegrationService.js';
import type { MicrosoftAccountDto } from '../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';
import { previousCapabilities } from '../../domain/models/DeskPermissions.js';

/** Older clients decode the original arrays into closed enums. Keep new grants separate on the wire. */
export function workspaceAccount(account: GoogleAccountDto | MicrosoftAccountDto) {
  const legacy = (permission: string) => previousCapabilities.has(permission);
  const additional = (permission: string) => !legacy(permission);
  const deskPermissions = {
    granted: account.grantedCapabilities.filter(additional),
    enabled: account.enabledCapabilities.filter(additional),
    missing: account.missingCapabilities.filter(additional),
    isDefaultFor: account.isDefaultFor.filter(service => service === 'contacts'),
  };
  if (Object.values(deskPermissions).every(values => !values.length)) return account;

  return {
    ...account,
    grantedCapabilities: account.grantedCapabilities.filter(legacy),
    enabledCapabilities: account.enabledCapabilities.filter(legacy),
    missingCapabilities: account.missingCapabilities.filter(legacy),
    isDefaultFor: account.isDefaultFor.filter(service => service !== 'contacts'),
    deskPermissions,
  };
}

export function workspaceAccounts(response: { accounts: (GoogleAccountDto | MicrosoftAccountDto)[]; defaults: object }) {
  const defaults = Object.fromEntries(Object.entries(response.defaults).filter(([service]) => service !== 'contacts'));

  return { ...response, defaults, accounts: response.accounts.map(workspaceAccount) };
}
