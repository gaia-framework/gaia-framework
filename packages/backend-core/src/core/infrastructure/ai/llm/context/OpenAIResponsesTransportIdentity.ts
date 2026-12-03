import { createHash } from 'node:crypto';
import type OpenAI from 'openai';
import { RunContextManagementError } from '../../../../domain/errors/RunContextManagementError.js';
import type { RunExecutionBinding, RunExecutionSession } from '../../../../domain/services/runs/RunExecutionSession.js';
import type { RunApprovalProviderContinuationBinding } from '../../../../domain/models/runs/RunApproval.js';

export function fingerprintResponsesTransport(client: Pick<OpenAI, 'baseURL' | 'organization' | 'project'>, model: string): string {
  const endpoint = new URL(client.baseURL);
  // Credentials and query-dependent routing cannot form a stable, non-secret identity.
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new RunContextManagementError('unsupported');
  }
  return createHash('sha256').update(JSON.stringify({
    endpoint: `${endpoint.origin}${withoutTrailingSlashes(endpoint.pathname)}`,
    model,
    organization: client.organization ?? null,
    project: client.project ?? null,
  })).digest('hex');
}

function withoutTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path.charCodeAt(end - 1) === 47) end--;

  return path.slice(0, end);
}

export function createResponsesExecutionBinding(model: string, transportIdentity?: string): RunExecutionBinding {
  if (!transportIdentity || !/^[a-f0-9]{64}$/.test(transportIdentity)) throw new RunContextManagementError('unsupported');
  return { provider: 'openai_responses', model, codecVersion: 2, transportIdentity };
}

export function responsesContinuationProtection(binding: RunExecutionBinding): RunApprovalProviderContinuationBinding {
  if (!binding.transportIdentity) throw new RunContextManagementError('unsupported');
  return { version: 3, model: binding.model, codecVersion: binding.codecVersion, transportIdentity: binding.transportIdentity };
}

export async function assertResponsesExecutionBinding(session: RunExecutionSession, binding: RunExecutionBinding): Promise<void> {
  if (!session.assertBinding) throw new RunContextManagementError('unsupported');
  await session.assertBinding(binding);
}
