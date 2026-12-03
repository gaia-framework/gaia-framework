import { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
export type {
  AccountEmailChangeStatus,
  AccountAccessRecoveryStatus,
  CurrentUser,
  DuplicateAccountSummary,
  StreamUserEventsResult,
  UserEvent,
  UserEventStreamHandlers,
  UserAuthenticatorSummary,
  UserIdentitySummary,
} from '@gaia-framework/browser-sdk';
import type { GaiaAuthOptions } from '@gaia-framework/browser-sdk';
import { config } from '../config/config';

const createClient = (clientOrAuth?: GaiaFrameworkClient | GaiaAuthOptions) => {
  if (clientOrAuth instanceof GaiaFrameworkClient) {
    return clientOrAuth;
  }

  return new GaiaFrameworkClient({
    endpoint: `${config.apiBaseUrl}${config.apiBasePath}`,
    auth: clientOrAuth ?? { session: { mode: 'cookies', clientId: 'gaia-web' } },
  });
};

export class UserService {
  private readonly client: GaiaFrameworkClient;

  constructor(clientOrAuth?: GaiaFrameworkClient | GaiaAuthOptions) {
    this.client = createClient(clientOrAuth);
  }

  registerUser(...args: Parameters<GaiaFrameworkClient['users']['registerUser']>) {
    return this.client.users.registerUser(...args);
  }

  requestAccountDeletion(...args: Parameters<GaiaFrameworkClient['users']['requestAccountDeletion']>) {
    return this.client.users.requestAccountDeletion(...args);
  }

  recoverAccount(...args: Parameters<GaiaFrameworkClient['users']['recoverAccount']>) {
    return this.client.users.recoverAccount(...args);
  }

  resendRecoveryEmail(...args: Parameters<GaiaFrameworkClient['users']['resendRecoveryEmail']>) {
    return this.client.users.resendRecoveryEmail(...args);
  }

  requestAccountAccessRecovery(...args: Parameters<GaiaFrameworkClient['users']['requestAccountAccessRecovery']>) {
    return this.client.users.requestAccountAccessRecovery(...args);
  }

  getAccountAccessRecoveryStatus(...args: Parameters<GaiaFrameworkClient['users']['getAccountAccessRecoveryStatus']>) {
    return this.client.users.getAccountAccessRecoveryStatus(...args);
  }

  completeAccountAccessRecovery(...args: Parameters<GaiaFrameworkClient['users']['completeAccountAccessRecovery']>) {
    return this.client.users.completeAccountAccessRecovery(...args);
  }

  cancelAccountAccessRecovery(...args: Parameters<GaiaFrameworkClient['users']['cancelAccountAccessRecovery']>) {
    return this.client.users.cancelAccountAccessRecovery(...args);
  }

  getDuplicateAccountSummary(...args: Parameters<GaiaFrameworkClient['users']['getDuplicateAccountSummary']>) {
    return this.client.users.getDuplicateAccountSummary(...args);
  }

  resolveDuplicateAccount(...args: Parameters<GaiaFrameworkClient['users']['resolveDuplicateAccount']>) {
    return this.client.users.resolveDuplicateAccount(...args);
  }

  getMe(...args: Parameters<GaiaFrameworkClient['users']['getMe']>) {
    return this.client.users.getMe(...args);
  }

  getCustomInstructions(...args: Parameters<GaiaFrameworkClient['users']['getCustomInstructions']>) {
    return this.client.users.getCustomInstructions(...args);
  }

  replaceCustomInstructions(...args: Parameters<GaiaFrameworkClient['users']['replaceCustomInstructions']>) {
    return this.client.users.replaceCustomInstructions(...args);
  }

  streamMeEvents(...args: Parameters<GaiaFrameworkClient['users']['streamMeEvents']>) {
    return this.client.users.streamMeEvents(...args);
  }

  unlinkIdentity(...args: Parameters<GaiaFrameworkClient['users']['unlinkIdentity']>) {
    return this.client.users.unlinkIdentity(...args);
  }

  revokeAuthenticator(...args: Parameters<GaiaFrameworkClient['users']['revokeAuthenticator']>) {
    return this.client.users.revokeAuthenticator(...args);
  }

  updateAuthenticatorNickname(...args: Parameters<GaiaFrameworkClient['users']['updateAuthenticatorNickname']>) {
    return this.client.users.updateAuthenticatorNickname(...args);
  }

  addEmailSignInMethod(...args: Parameters<GaiaFrameworkClient['users']['addEmailSignInMethod']>) {
    return this.client.users.addEmailSignInMethod(...args);
  }

  changePassword(...args: Parameters<GaiaFrameworkClient['users']['changePassword']>) {
    return this.client.users.changePassword(...args);
  }

  updateProfileName(...args: Parameters<GaiaFrameworkClient['users']['updateProfileName']>) {
    return this.client.users.updateProfileName(...args);
  }

  getAccountEmailChangeStatus(...args: Parameters<GaiaFrameworkClient['users']['getAccountEmailChangeStatus']>) {
    return this.client.users.getAccountEmailChangeStatus(...args);
  }

  requestAccountEmailChange(...args: Parameters<GaiaFrameworkClient['users']['requestAccountEmailChange']>) {
    return this.client.users.requestAccountEmailChange(...args);
  }

  resendAccountEmailChange(...args: Parameters<GaiaFrameworkClient['users']['resendAccountEmailChange']>) {
    return this.client.users.resendAccountEmailChange(...args);
  }

  cancelAccountEmailChange(...args: Parameters<GaiaFrameworkClient['users']['cancelAccountEmailChange']>) {
    return this.client.users.cancelAccountEmailChange(...args);
  }

  confirmAccountEmailChange(...args: Parameters<GaiaFrameworkClient['users']['confirmAccountEmailChange']>) {
    return this.client.users.confirmAccountEmailChange(...args);
  }

  getApiKeys(...args: Parameters<GaiaFrameworkClient['users']['getApiKeys']>) {
    return this.client.users.getApiKeys(...args);
  }

  createApiKey(...args: Parameters<GaiaFrameworkClient['users']['createApiKey']>) {
    return this.client.users.createApiKey(...args);
  }

  revokeApiKey(...args: Parameters<GaiaFrameworkClient['users']['revokeApiKey']>) {
    return this.client.users.revokeApiKey(...args);
  }
}
