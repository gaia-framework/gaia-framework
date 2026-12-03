import type { HttpOperationExamples } from '../../../../../../shared/http/openapi/contractExamples.js';
import { nativeInitialDispositionRequestExample, nativeInitialDispositionExample } from './NativeInitialDispositionExamples.openapi.js';

export const computerExample = {
  id: '00000000-0000-4000-8000-000000000101', userId: 'user-example', name: 'Example Computer',
  placement: { profileId: 'local-default', profileRevision: 'a'.repeat(64), provider: 'docker' },
  status: 'stopped', revision: 0, assignmentGeneration: 0,
  createdAt: '2026-10-25T12:00:00.000Z', updatedAt: '2026-10-25T12:00:00.000Z',
};
export const computerWorkspaceExample = {
  id: '00000000-0000-4000-8000-000000000102', computerId: computerExample.id, conversationId: null,
  status: 'retained', durable: true, placement: computerExample.placement, createdAt: computerExample.createdAt,
};
export const computersExamples: Record<string, HttpOperationExamples> = {
  computersApproveInitialDisposition: { request: nativeInitialDispositionRequestExample, response: nativeInitialDispositionExample,
    responses: { 400: { code: 'computer_invalid_request' }, 401: { code: 'unauthorized' }, 403: { error: 'CSRF validation failed', code: 'csrf_validation_failed' },
      404: { code: 'computer_not_found' }, 409: { code: 'computer_conflict' }, 503: { code: 'computer_unavailable' } } },
  computersSetPreference: { request: { computerId: computerExample.id }, response: { computerId: computerExample.id }, responses: { 404: { code: 'computer_not_found' } } },
  computersList: { response: { computers: [computerExample], nextCursor: computerExample.id, personalProfile: { id: 'personal-linux', location: 'eastus2' },
    executionProfiles: ['batch', 'local-default'],
    workspacePools: [{ id: 'batch', resources: { workspaceCpuMillis: 1000, workspaceMemoryBytes: 1073741824, workspaceStorageGiB: 8 } }],
    personalProfiles: [{ id: 'personal-linux', name: 'Standard', location: 'eastus2', primary: true,
      resources: { workspaceCpuMillis: 1000, workspaceMemoryBytes: 2147483648, dataDisk: { sizeGiB: 64, sku: 'StandardSSD_LRS' } } }] }, responses: { 400: { code: 'computer_invalid_request' }, 401: { code: 'unauthorized' }, 409: { code: 'workspace_profile_changed' }, 503: { code: 'computer_unavailable' } } },
  computersCreate: { request: { name: 'Example Computer', profileId: 'local-default' }, response: computerExample, responses: { 400: { code: 'computer_invalid_request' }, 409: { code: 'workspace_profile_disabled' }, 503: { code: 'computer_unavailable' } } },
  computersInspect: { response: { ...computerExample, name: 'Example native Computer',
    placement: { ...computerExample.placement, profileId: 'native-headless' },
    status: 'ready', revision: 2, assignmentGeneration: 1, executionAvailability: 'recovery_required', executionUnavailableReason: 'recovery_required' }, responses: { 404: { code: 'computer_not_found' }, 503: { code: 'computer_unavailable' } } },
  computersWorkspaces: { response: { workspaces: [computerWorkspaceExample] }, responses: { 404: { code: 'computer_not_found' }, 409: { code: 'computer_conflict' } } },
  computersOperate: { request: { operationId: '00000000-0000-4000-8000-000000000103', action: 'start' }, response: { ...computerExample, status: 'ready', revision: 1 }, responses: { 404: { code: 'computer_not_found' }, 409: { code: 'computer_has_workspaces' } } },
  computersApproveCapacity: {
    request: { policyId: '00000000-0000-4000-8000-000000000105', machineId: '00000000-0000-4000-8000-000000000106',
      assignmentGeneration: 1, expectedComputerRevision: 2, configDigest: 'a'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 2147483648 } },
    response: { version: 1, computerId: computerExample.id, policyId: '00000000-0000-4000-8000-000000000105', policyRevision: 1,
      policyDigest: 'b'.repeat(64), phase: 'pending', admission: 'closed-prerequisites',
      total: { cpuMillis: 2000, memoryBytes: 2147483648 }, createdAt: computerExample.createdAt },
    responses: { 400: { code: 'computer_invalid_request' }, 404: { code: 'computer_not_found' },
      409: { code: 'computer_conflict' }, 503: { code: 'computer_unavailable' } },
  },
  computersInspectCapacity: {
    response: { version: 1, computerId: computerExample.id, machineId: '00000000-0000-4000-8000-000000000106', assignmentGeneration: 1,
      status: 'active', policy: { id: '00000000-0000-4000-8000-000000000105', revision: 1, digest: 'b'.repeat(64),
        total: { cpuMillis: 2000, memoryBytes: 2147483648 } }, activationGeneration: 1,
      held: { generations: '1', cpuMillis: '1000', memoryBytes: '1073741824' } },
    responses: { 404: { code: 'computer_not_found' }, 503: { code: 'computer_unavailable' } },
  },
};
