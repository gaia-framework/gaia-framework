import type { TokenCredential } from '@azure/core-auth';
import { ClientCertificateCredential, ManagedIdentityCredential, WorkloadIdentityCredential } from '@azure/identity';
import type { AzureHostedComputersConfig } from '../../../../../config/AzureHostedComputersConfig.js';

export function hostedAzureCredential(policy: AzureHostedComputersConfig): TokenCredential {
  const source = policy.allocatorCredential;
  if (source.kind === 'managed-identity') return new ManagedIdentityCredential({ clientId: policy.allocatorClientId });
  if (source.kind === 'certificate') return new ClientCertificateCredential(policy.tenantId, policy.allocatorClientId, source.certificatePath);
  return new WorkloadIdentityCredential({ tenantId: policy.tenantId, clientId: policy.allocatorClientId, tokenFilePath: source.tokenFile });
}

export interface HostedArmRequest {
  request(method: 'GET' | 'PUT' | 'POST' | 'PATCH', id: string, version: string, body?: object): Promise<Response>;
}

export class HostedAzureResourceManager implements HostedArmRequest {
  constructor(private readonly credential: TokenCredential) {}

  async request(method: 'GET' | 'PUT' | 'POST' | 'PATCH', id: string, version: string, body?: object): Promise<Response> {
    const url = new URL('https://management.azure.com' + id);
    url.searchParams.set('api-version', version);
    if (url.origin !== 'https://management.azure.com' || !url.pathname.startsWith('/subscriptions/')) throw new Error('Invalid ARM target');
    const signal = AbortSignal.timeout(15_000);
    const token = await this.credential.getToken('https://management.azure.com/.default', { abortSignal: signal });
    if (!token) throw new Error('Hosted allocator identity unavailable');
    const headers: Record<string, string> = { Authorization: 'Bearer ' + token.token };
    if (body) headers['Content-Type'] = 'application/json';
    if (method === 'PUT') headers['If-None-Match'] = '*';

    return fetch(url, { method, signal, redirect: 'error', headers, body: body && JSON.stringify(body) });
  }
}
