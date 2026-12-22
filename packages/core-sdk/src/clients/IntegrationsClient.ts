import type { DeskDecision, DeskEntry, DeskInput, DeskItem, DeskSearch } from './Desk';
import type { Transport } from '../transport';
import type { RequestOptions } from '../types/index.js';
import { createApiClientError } from './AuthClient';

export interface IntegrationAccount {
  provider: string;
  name?: string;
  description?: string;
  enabled?: boolean;
  providerAccountUsername?: string;
  providerAccountId?: string;
  createdAt?: string;
  scopes?: string[];
  supportsAppInstallFlow?: boolean;
  supportsOAuthFlow?: boolean;
  supportsAppOAuthFlow?: boolean;
  supportsAppInstallationLink?: boolean;
}

export type GoogleCapability = 'gmail.read' | 'gmail.send' | 'drive.read' | 'calendar.read' | 'calendar.write' | 'contacts.read' | 'contacts.write' | 'gmail.drafts' | 'gmail.organize' | 'drive.create' | 'drive.write';
export type GoogleIntegrationServiceName = 'gmail' | 'drive' | 'calendar' | 'contacts';
export type MicrosoftCapability = 'outlook.read' | 'outlook.send' | 'onedrive.read' | 'calendar.read' | 'calendar.write' | 'contacts.read' | 'contacts.write' | 'outlook.drafts' | 'outlook.organize' | 'onedrive.create' | 'onedrive.write';
export type MicrosoftIntegrationServiceName = 'outlook' | 'onedrive' | 'calendar' | 'contacts';

export interface IntegrationCalendarSummary {
  id: string;
  name: string;
  timeZone?: string;
  primary: boolean;
  canWrite: boolean;
}

export interface IntegrationCalendars {
  calendars: IntegrationCalendarSummary[];
  incomplete?: true;
  notice?: string;
  preferredCalendarId?: string;
  nextPageToken?: string;
}

export interface MicrosoftIntegrationAccount {
  provider: 'microsoft';
  providerAccountId: string;
  providerAccountUsername: string;
  email?: string;
  displayName?: string;
  tenantId: string;
  accountKind: 'personal' | 'organization';
  grantedCapabilities: MicrosoftCapability[];
  enabledCapabilities: MicrosoftCapability[];
  missingCapabilities: MicrosoftCapability[];
  reconnectRequired: boolean;
  status: 'connected' | 'reconnect_required';
  isDefaultFor: MicrosoftIntegrationServiceName[];
  preferredCalendarId?: string;
}

export interface MicrosoftIntegrationAccounts {
  accounts: MicrosoftIntegrationAccount[];
  defaults: Partial<Record<MicrosoftIntegrationServiceName, string>>;
}

export interface MicrosoftIntegrationTransaction {
  txnId: string;
  provider: 'microsoft';
  status: 'pending' | 'connected' | 'failed';
  providerAccountId?: string;
  error?: string;
}

export interface GoogleIntegrationAccount {
  provider: 'google';
  providerAccountId: string;
  providerAccountUsername: string;
  email?: string;
  displayName?: string;
  grantedCapabilities: GoogleCapability[];
  enabledCapabilities: GoogleCapability[];
  missingCapabilities: GoogleCapability[];
  reconnectRequired: boolean;
  revocationPending?: boolean;
  status: 'connected' | 'reconnect_required';
  isDefaultFor: GoogleIntegrationServiceName[];
  preferredCalendarId?: string;
}

export interface GoogleIntegrationAccounts {
  accounts: GoogleIntegrationAccount[];
  defaults: Partial<Record<GoogleIntegrationServiceName, string>>;
}

export interface GoogleIntegrationTransaction {
  txnId: string;
  provider: 'google';
  status: 'pending' | 'connected' | 'failed';
  providerAccountId?: string;
  error?: string;
}

export interface GitHubAppInstallation<Id extends string | number = string | number> {
  id: Id;
  accountId: Id;
  accountLogin: string;
  accountType?: string;
  [key: string]: unknown;
}

export class IntegrationsClient {
  constructor(private readonly transport: Transport) {}

  async listMicrosoftAccounts(): Promise<MicrosoftIntegrationAccounts> {
    const response = await this.workspaceRequest<MicrosoftIntegrationAccounts>('microsoft', '/accounts');

    const accounts = response.accounts.map(mergeDeskPermissions);
    const contact = accounts.find(account => account.isDefaultFor?.includes('contacts'));
    const defaults = contact ? { ...response.defaults, contacts: contact.providerAccountId } : response.defaults;

    return { ...response, accounts, defaults };
  }

  async startMicrosoftConnection(input: {
    capabilities: MicrosoftCapability[];
    providerAccountId?: string;
    redirectUri: string;
  }): Promise<{ txnId: string; url: string }> {
    return this.workspaceRequest('microsoft', '/oauth/start', 'POST', input);
  }

  async getMicrosoftTransaction(txnId: string): Promise<MicrosoftIntegrationTransaction> {
    return this.workspaceRequest('microsoft', `/oauth/transactions/${encodeURIComponent(txnId)}`);
  }

  /** Pass 2 and the complete enabled list to change Desk access. Omit it to preserve existing Desk grants. */
  async setMicrosoftCapabilities(
    providerAccountId: string,
    enabledCapabilities: MicrosoftCapability[],
    capabilityVersion?: 2
  ): Promise<MicrosoftIntegrationAccount> {
    const result = await this.workspaceRequest<{ account: MicrosoftIntegrationAccount }>(
      'microsoft', `/accounts/${encodeURIComponent(providerAccountId)}`, 'PATCH', { enabledCapabilities, capabilityVersion },
    );

    return mergeDeskPermissions(result.account);
  }

  async setMicrosoftDefault(service: MicrosoftIntegrationServiceName, providerAccountId: string): Promise<void> {
    await this.workspaceRequest('microsoft', `/defaults/${encodeURIComponent(service)}`, 'PUT', { providerAccountId });
  }

  async disconnectMicrosoftAccount(providerAccountId: string): Promise<void> {
    await this.workspaceRequest('microsoft', `/accounts/${encodeURIComponent(providerAccountId)}`, 'DELETE');
  }

  async listIntegrationCalendars(
    provider: 'google' | 'microsoft',
    providerAccountId: string,
    pageToken?: string
  ): Promise<IntegrationCalendars> {
    const query = pageToken ? `?${new URLSearchParams({ pageToken })}` : '';

    return this.workspaceRequest(provider, `/accounts/${encodeURIComponent(providerAccountId)}/calendars${query}`);
  }

  async setPreferredIntegrationCalendar(
    provider: 'google' | 'microsoft',
    providerAccountId: string,
    calendarId: string
  ): Promise<void> {
    await this.workspaceRequest(
      provider,
      `/accounts/${encodeURIComponent(providerAccountId)}/default-calendar`,
      'PUT',
      { calendarId }
    );
  }

  async downloadMicrosoftFile(downloadId: string, options?: RequestOptions): Promise<Response> {
    return this.downloadWorkspaceFile('microsoft', downloadId, options);
  }

  async listGoogleAccounts(): Promise<GoogleIntegrationAccounts> {
    const response = await this.googleRequest<GoogleIntegrationAccounts>('/accounts');

    const accounts = response.accounts.map(mergeDeskPermissions);
    const contact = accounts.find(account => account.isDefaultFor?.includes('contacts'));
    const defaults = contact ? { ...response.defaults, contacts: contact.providerAccountId } : response.defaults;

    return { ...response, accounts, defaults };
  }

  async startGoogleConnection(input: {
    capabilities: GoogleCapability[];
    providerAccountId?: string;
    redirectUri: string;
  }): Promise<{ txnId: string; url: string }> {
    return this.googleRequest('/oauth/start', 'POST', input);
  }

  async getGoogleTransaction(txnId: string): Promise<GoogleIntegrationTransaction> {
    return this.googleRequest(`/oauth/transactions/${encodeURIComponent(txnId)}`);
  }

  /** Pass 2 and the complete enabled list to change Desk access. Omit it to preserve existing Desk grants. */
  async setGoogleCapabilities(
    providerAccountId: string,
    enabledCapabilities: GoogleCapability[],
    capabilityVersion?: 2
  ): Promise<GoogleIntegrationAccount> {
    const result = await this.googleRequest<{ account: GoogleIntegrationAccount }>(
      `/accounts/${encodeURIComponent(providerAccountId)}`,
      'PATCH',
      { enabledCapabilities, capabilityVersion }
    );

    return mergeDeskPermissions(result.account);
  }

  async setGoogleDefault(service: GoogleIntegrationServiceName, providerAccountId: string): Promise<void> {
    await this.googleRequest(`/defaults/${encodeURIComponent(service)}`, 'PUT', { providerAccountId });
  }

  async disconnectGoogleAccount(providerAccountId: string): Promise<void> {
    await this.googleRequest(`/accounts/${encodeURIComponent(providerAccountId)}`, 'DELETE');
  }

  /** Retrieve an owner-scoped temporary download through the authenticated GAIA transport. */
  async downloadGoogleFile(downloadId: string, options?: RequestOptions): Promise<Response> {
    return this.downloadWorkspaceFile('google', downloadId, options);
  }

  private async downloadWorkspaceFile(
    provider: 'google' | 'microsoft',
    downloadId: string,
    options?: RequestOptions
  ): Promise<Response> {
    const response = await this.transport.request(`/integrations/${provider}/downloads/${encodeURIComponent(downloadId)}`, {
      method: 'GET',
      headers: { ...(options?.headers ?? {}) },
      signal: options?.signal,
    }, options?.token);

    if (!response.ok) throw await createApiClientError(response, `${provider} download failed: ${response.status}`);

    return response;
  }

  listDesk(): Promise<{ contacts: DeskEntry[]; items: DeskItem[] }> {
    return this.workspaceRequest('desk', '');
  }

  searchDesk(query: DeskSearch): Promise<{ entries: DeskEntry[]; partial: boolean }> {
    return this.workspaceRequest('desk', '/search', 'POST', query);
  }

  getDeskMessageLink(input: Pick<DeskSearch, 'provider' | 'providerAccountId'> & { messageId: string }): Promise<{ url: string }> {
    return this.workspaceRequest('desk', '/message-link', 'POST', input);
  }

  prepareDesk(input: DeskInput & { id?: string; revision?: number; expectedOwnerId?: string }): Promise<DeskItem> {
    return this.workspaceRequest('desk', '/prepare', 'POST', input);
  }

  getDeskItem(id: string): Promise<DeskItem> {
    return this.workspaceRequest('desk', '/items/' + encodeURIComponent(id));
  }

  checkDeskDraft(id: string): Promise<{ status: 'unchanged' | 'changed' | 'unavailable' }> {
    return this.workspaceRequest('desk', '/items/' + encodeURIComponent(id) + '/check-draft', 'POST', {});
  }

  decideDesk(id: string, decision: DeskDecision): Promise<DeskItem> {
    return this.workspaceRequest('desk', '/items/' + encodeURIComponent(id) + '/decision', 'POST', decision);
  }

  async downloadDeskDocument(id: string): Promise<Response> {
    const response = await this.transport.request('/integrations/desk/items/' + encodeURIComponent(id) + '/download', { method: 'GET' });
    if (!response.ok) throw await createApiClientError(response, 'Document unavailable.');

    return response;
  }

  private async googleRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
    return this.workspaceRequest('google', path, method, body);
  }

  private async workspaceRequest<T>(
    provider: 'google' | 'microsoft' | 'mcp' | 'desk',
    path: string,
    method = 'GET',
    body?: unknown
  ): Promise<T> {
    const response = await this.transport.request(`/integrations/${provider}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (!response.ok)
      throw await createApiClientError(response, `${provider} integration request failed: ${response.status}`);

    return await response.json() as T;
  }

  listMcpEndpoints() {
    return this.workspaceRequest<{ mode: 'approved-origins' | 'any-public-https'; origins: string[]; servers: { id: string; label: string; url: string; tools: string[] }[] }>('mcp', '/endpoints');
  }

  saveMcpEndpoint(input: { label: string; url: string; tools: string[]; token?: string }) {
    return this.workspaceRequest<{ id: string }>('mcp', '/endpoints', 'POST', input);
  }

  removeMcpEndpoint(id: string) {
    return this.workspaceRequest<{ connected: boolean }>('mcp', '/endpoints/' + encodeURIComponent(id), 'DELETE');
  }

  listPersonalMcpServers() {
    return this.workspaceRequest<{ servers: { id: string; connected: boolean }[] }>('mcp', '/servers');
  }

  startPersonalMcpConnection(id: string) {
    return this.workspaceRequest<{ authorizationUrl: string; state: string }>('mcp', `/servers/${encodeURIComponent(id)}/connect`, 'POST');
  }

  completePersonalMcpConnection(id: string, input: { state: string; code: string; issuer: string }) {
    return this.workspaceRequest<{ connected: boolean }>('mcp', `/servers/${encodeURIComponent(id)}/complete`, 'POST', input);
  }

  disconnectPersonalMcpServer(id: string) {
    return this.workspaceRequest<{ connected: boolean }>('mcp', `/servers/${encodeURIComponent(id)}`, 'DELETE');
  }

  async listAvailable(): Promise<IntegrationAccount[]> {
    const response = await this.transport.request('/integrations', { method: 'GET' });
    if (!response.ok) throw await createApiClientError(response, `Failed to fetch available integrations: ${response.status}`);
    return (await response.json() as { integrations: IntegrationAccount[] }).integrations;
  }

  async listConnected(): Promise<IntegrationAccount[]> {
    const response = await this.transport.request('/integrations/connected', { method: 'GET' });
    if (!response.ok) throw await createApiClientError(response, `Failed to fetch connected integrations: ${response.status}`);
    return (await response.json() as { integrations: IntegrationAccount[] }).integrations;
  }

  async disconnect(provider: string, options: { providerAccountUsername?: string; authType?: string } = {}): Promise<void> {
    const query = new URLSearchParams();
    if (options.providerAccountUsername) query.set('providerAccountUsername', options.providerAccountUsername);
    if (options.authType) query.set('authType', options.authType);
    const suffix = query.size ? `?${query.toString()}` : '';
    const response = await this.transport.request(`/integrations/${encodeURIComponent(provider)}${suffix}`, { method: 'DELETE' });
    if (!response.ok) throw await createApiClientError(response, `Failed to disconnect integration: ${response.status}`);
  }

  async setPrimary(provider: string, providerAccountId: string): Promise<void> {
    const response = await this.transport.request(
      `/integrations/${encodeURIComponent(provider)}/${encodeURIComponent(providerAccountId)}/primary`,
      { method: 'PATCH' },
    );
    if (!response.ok) throw await createApiClientError(response, `Failed to set primary integration: ${response.status}`);
  }

  listGitHubAppInstallations(scope: 'linked'): Promise<GitHubAppInstallation<string>[]>;
  listGitHubAppInstallations(scope?: 'linked'): Promise<GitHubAppInstallation[]>;
  async listGitHubAppInstallations(scope?: 'linked'): Promise<GitHubAppInstallation[]> {
    const path = '/integrations/github/app/installations' + (scope ? '?scope=linked' : '');
    const response = await this.transport.request(path, { method: 'GET' });
    if (!response.ok) throw await createApiClientError(response, `Failed to fetch installations: ${response.status}`);
    return (await response.json() as { installations: GitHubAppInstallation[] }).installations;
  }

  async listGitHubAppRepositories(installationId: string, options?: RequestOptions): Promise<Array<{ id: string; fullName: string }>> {
    const path = '/integrations/github/app/installations/' + encodeURIComponent(installationId) + '/repositories';
    const response = await this.transport.request(path, { method: 'GET', signal: options?.signal, cache: 'no-store' }, options?.token);
    if (!response.ok) throw await createApiClientError(response, 'Failed to fetch GitHub repositories');
    return (await response.json()).repositories;
  }

  async linkGitHubAppInstallation(input: {
    installationId: string;
    accountLogin: string;
    accountType?: string;
  }): Promise<void> {
    const response = await this.transport.request('/integrations/github/app/link-installation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw await createApiClientError(response, `Failed to link installation: ${response.status}`);
  }
}

function mergeDeskPermissions<T extends GoogleIntegrationAccount | MicrosoftIntegrationAccount>(account: T): T {
  const { deskPermissions } = account as T & {
    deskPermissions?: { granted: string[]; enabled: string[]; missing: string[]; isDefaultFor: string[] };
  };
  if (!deskPermissions) return account;

  return {
    ...account,
    grantedCapabilities: [...account.grantedCapabilities, ...deskPermissions.granted],
    enabledCapabilities: [...account.enabledCapabilities, ...deskPermissions.enabled],
    missingCapabilities: [...account.missingCapabilities, ...deskPermissions.missing],
    isDefaultFor: [...account.isDefaultFor, ...deskPermissions.isDefaultFor],
  };
}
