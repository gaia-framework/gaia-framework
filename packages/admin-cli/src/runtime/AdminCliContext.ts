import {
  CliAuthSession,
  CliOperationAuthorizationFlow,
  CliProfileStore,
  createNativeOrSessionCredentialStore,
} from '@gaia-framework/cli-core';
import type { AdminAssuranceAction } from '@gaia-framework/core-sdk';
import { ApiClientError, GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { confirmDestructiveAction } from './CommandSupport.js';

export interface AdminCliGlobalOptions {
  profile?: string;
  noBrowser?: boolean;
  noStore?: boolean;
  json?: boolean;
}

export async function createAdminCliContext(options: AdminCliGlobalOptions) {
  const profiles = new CliProfileStore('admin-cli');
  const profile = await profiles.resolve(options.profile);
  const credentials = await createNativeOrSessionCredentialStore('GAIA Framework Admin CLI', options.noStore);
  const auth = new CliAuthSession(
    profiles,
    credentials,
    { clientId: 'gaia-admin-cli', scope: 'admin_cli' },
    profile.name,
  );
  let interactiveLoginOccurred = false;
  const getAccessToken = async (): Promise<string> => {
    try {
      return await auth.getAccessToken();
    } catch (error) {
      if (!(error instanceof Error) || !/not authenticated|session expired/i.test(error.message)) throw error;
      await auth.login({ noBrowser: options.noBrowser });
      interactiveLoginOccurred = true;
      return auth.getAccessToken();
    }
  };
  const client = new GaiaFrameworkClient({
    endpoint: profile.apiUrl,
    auth: { credential: { getAccessToken } },
  });
  const statusClient = new GaiaFrameworkClient({
    endpoint: profile.apiUrl,
    auth: { credential: { getAccessToken: () => auth.getAccessToken() } },
  });
  const operationAuthorization = new CliOperationAuthorizationFlow(client.auth, getAccessToken);

  return {
    auth,
    client,
    statusClient,
    profile,
    async protectedOperation<T>(action: AdminAssuranceAction, operation: (verificationToken?: string) => Promise<T>): Promise<T> {
      await getAccessToken();
      if (interactiveLoginOccurred) {
        await confirmDestructiveAction('Administrator sign-in completed. Confirm this operation?');
        interactiveLoginOccurred = false;
      }
      try {
        return await operation();
      } catch (error) {
        if (!(error instanceof ApiClientError) || error.code !== 'assurance_required') throw error;
        const verificationToken = await operationAuthorization.authorize(action, {
          noBrowser: options.noBrowser,
          onAuthorizationUrl: url => process.stderr.write(`Open this URL to authorize the operation:\n${url}\n`),
        });
        return operation(verificationToken);
      }
    },
  };
}

export type AdminCliContext = Awaited<ReturnType<typeof createAdminCliContext>>;
