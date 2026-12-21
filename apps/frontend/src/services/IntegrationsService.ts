import { config } from "../config/config";
import type { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import type {
  GoogleCapability,
  GoogleIntegrationServiceName,
  IntegrationAccount,
  MicrosoftCapability,
  MicrosoftIntegrationServiceName
} from '@gaia-framework/core-sdk';

export type Integration = IntegrationAccount;

export class IntegrationsService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  get desk() {
    return this.client.integrations;
  }

  get personalMcp() {
    return this.client.integrations;
  }

  listGoogleAccounts() {
    return this.client.integrations.listGoogleAccounts();
  }

  listMicrosoftAccounts() {
    return this.client.integrations.listMicrosoftAccounts();
  }

  startMicrosoftConnection(input: { capabilities: MicrosoftCapability[]; providerAccountId?: string; redirectUri: string }) {
    return this.client.integrations.startMicrosoftConnection(input);
  }

  getMicrosoftTransaction(txnId: string) {
    return this.client.integrations.getMicrosoftTransaction(txnId);
  }

  setMicrosoftCapabilities(id: string, capabilities: MicrosoftCapability[], capabilityVersion?: 2) {
    return this.client.integrations.setMicrosoftCapabilities(id, capabilities, capabilityVersion);
  }

  setMicrosoftDefault(service: MicrosoftIntegrationServiceName, id: string) {
    return this.client.integrations.setMicrosoftDefault(service, id);
  }

  disconnectMicrosoftAccount(id: string) {
    return this.client.integrations.disconnectMicrosoftAccount(id);
  }

  listIntegrationCalendars(provider: 'google' | 'microsoft', id: string, pageToken?: string) {
    return this.client.integrations.listIntegrationCalendars(provider, id, pageToken);
  }

  setPreferredIntegrationCalendar(provider: 'google' | 'microsoft', id: string, calendarId: string) {
    return this.client.integrations.setPreferredIntegrationCalendar(provider, id, calendarId);
  }

  startGoogleConnection(input: { capabilities: GoogleCapability[]; providerAccountId?: string; redirectUri: string }) {
    return this.client.integrations.startGoogleConnection(input);
  }

  getGoogleTransaction(txnId: string) {
    return this.client.integrations.getGoogleTransaction(txnId);
  }

  setGoogleCapabilities(id: string, capabilities: GoogleCapability[], capabilityVersion?: 2) {
    return this.client.integrations.setGoogleCapabilities(id, capabilities, capabilityVersion);
  }

  setGoogleDefault(service: GoogleIntegrationServiceName, id: string) {
    return this.client.integrations.setGoogleDefault(service, id);
  }

  disconnectGoogleAccount(id: string) {
    return this.client.integrations.disconnectGoogleAccount(id);
  }

  downloadGoogleFile(id: string, signal?: AbortSignal) {
    return this.client.integrations.downloadGoogleFile(id, { signal });
  }

  downloadMicrosoftFile(id: string, signal?: AbortSignal) {
    return this.client.integrations.downloadMicrosoftFile(id, { signal });
  }

  async getAvailableIntegrations(): Promise<Integration[]> {
    return this.client.integrations.listAvailable();
  }

  async getConnectedIntegrations(): Promise<Integration[]> {
    return this.client.integrations.listConnected();
  }

  async connectIntegration(provider: string, redirectUri?: string): Promise<void> {
    const uri = redirectUri || window.location.origin;
    const url = `${config.apiBaseUrl}${config.apiBasePath}/integrations/${provider}/oauth/authorize?redirectUri=${encodeURIComponent(uri)}`;
    window.location.href = url;
  }

  async disconnectIntegration(
    provider: string,
    providerAccountUsername?: string,
    authType?: string
  ): Promise<void> {
    await this.client.integrations.disconnect(provider, { providerAccountUsername, authType });
  }

  async setPrimaryIntegration(provider: string, providerAccountId: string): Promise<void> {
    await this.client.integrations.setPrimary(provider, providerAccountId);
  }

  async installApp(provider: string, redirectUri?: string): Promise<void> {
    const uri = redirectUri || window.location.origin;
    const url = `${config.apiBaseUrl}${config.apiBasePath}/integrations/${provider}/app/install?redirectUri=${encodeURIComponent(uri)}`;
    window.location.href = url;
  }

  getGithubAppRepositories(installationId: string, options?: { signal?: AbortSignal }) {
    return this.client.integrations.listGitHubAppRepositories(installationId, options);
  }

  async getGithubAppInstallations(scope?: 'linked') {
    return this.client.integrations.listGitHubAppInstallations(scope);
  }

  async linkGithubAppInstallationById(installationId: string, accountLogin: string, accountType?: string): Promise<void> {
    await this.client.integrations.linkGitHubAppInstallation({ installationId, accountLogin, accountType });
  }

  async startGithubAppDiscovery(redirectUri?: string): Promise<void> {
    const uri = redirectUri || window.location.origin;
    const url = `${config.apiBaseUrl}${config.apiBasePath}/integrations/github/app/oauth/authorize?redirectUri=${encodeURIComponent(uri)}`;
    window.location.href = url;
  }

}
