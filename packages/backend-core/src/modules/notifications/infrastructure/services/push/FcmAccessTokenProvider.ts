import {
  GoogleAuth,
  IdentityPoolClient,
  Impersonated,
  type AuthClient,
} from 'google-auth-library';
import type { ConfigService } from '@gaia-framework/config';
import { AzureManagedIdentitySubjectTokenSupplier } from './AzureManagedIdentitySubjectTokenSupplier.js';

const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const FIREBASE_MESSAGING_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

export interface FcmAccessTokenProvider {
  getAccessToken(forceRefresh?: boolean): Promise<string>;
}

export class GoogleFcmAccessTokenProvider implements FcmAccessTokenProvider {
  private client: AuthClient | null = null;

  constructor(private readonly config: ConfigService) {}

  async getAccessToken(forceRefresh = false): Promise<string> {
    if (forceRefresh) this.client = null;
    this.client ??= await this.createClient();
    const response = await this.client.getAccessToken();
    if (!response.token) throw new Error('FCM access token is unavailable');
    return response.token;
  }

  private async createClient(): Promise<AuthClient> {
    const mode = this.config.getOptionalString('notifications.push.fcm.credentialMode') ?? 'application_default';
    const serviceAccountEmail = this.requireConfig('notifications.push.fcm.serviceAccountEmail');
    if (mode === 'azure_workload_identity') {
      return this.createAzureWorkloadIdentityClient(serviceAccountEmail);
    }

    const sourceClient = await new GoogleAuth({ scopes: [CLOUD_PLATFORM_SCOPE] }).getClient();
    return new Impersonated({
      sourceClient,
      targetPrincipal: serviceAccountEmail,
      targetScopes: [FIREBASE_MESSAGING_SCOPE],
      lifetime: 3600,
    });
  }

  private createAzureWorkloadIdentityClient(serviceAccountEmail: string): AuthClient {
    const workloadIdentityAudience = this.requireConfig('notifications.push.fcm.workloadIdentityProviderAudience');
    const azureManagedIdentityAudience = this.requireConfig('notifications.push.fcm.azureManagedIdentityAudience');
    const encodedServiceAccount = encodeURIComponent(serviceAccountEmail);

    return new IdentityPoolClient({
      audience: workloadIdentityAudience,
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      token_url: 'https://sts.googleapis.com/v1/token',
      service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodedServiceAccount}:generateAccessToken`,
      service_account_impersonation: { token_lifetime_seconds: 3600 },
      scopes: [FIREBASE_MESSAGING_SCOPE],
      subject_token_supplier: new AzureManagedIdentitySubjectTokenSupplier(azureManagedIdentityAudience),
    });
  }

  private requireConfig(key: string): string {
    const value = this.config.getOptionalString(key)?.trim();
    if (!value) throw new Error(`FCM configuration is incomplete: ${key}`);
    return value;
  }
}
