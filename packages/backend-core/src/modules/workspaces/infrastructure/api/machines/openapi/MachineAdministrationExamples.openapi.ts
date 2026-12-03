import type { HttpOperationExamples } from '../../../../../../shared/http/openapi/contractExamples.js';

export const machineAdministrationExamples: Record<string, HttpOperationExamples> = {
  machinesInitializeHostedData: {
    request: { assignmentId: '00000000-0000-4000-8000-000000000301', computerId: '00000000-0000-4000-8000-000000000101',
      vmId: '00000000-0000-4000-8000-000000000401', filesystemUuid: '00000000-0000-4000-8000-000000000501', guestReleaseSha256: 'a'.repeat(64) },
    response: { assignmentId: '00000000-0000-4000-8000-000000000301', filesystemUuid: '00000000-0000-4000-8000-000000000501' },
    responses: { 400: { code: 'machine_invalid_request' }, 401: { code: 'guest_identity_required' }, 403: { code: 'hosted_guest_refused' }, 503: { code: 'machine_authority_unavailable' } },
  },
  machinesEnrollHostedGuest: {
    request: { assignmentId: '00000000-0000-4000-8000-000000000301', computerId: '00000000-0000-4000-8000-000000000101',
      vmId: '00000000-0000-4000-8000-000000000401', filesystemUuid: '00000000-0000-4000-8000-000000000501', guestReleaseSha256: 'a'.repeat(64) },
    response: { id: '00000000-0000-4000-8000-000000000201', enrollmentToken: 'synthetic-example-not-a-live-enrollment-token', expiresAt: '2026-10-25T13:00:00.000Z' },
    responses: { 400: { code: 'machine_invalid_request' }, 401: { code: 'guest_identity_required' }, 403: { code: 'hosted_guest_refused' }, 503: { code: 'machine_authority_unavailable' } },
  },
  machinesCreateEnrollment: {
    request: { userId: 'user-example', computerId: '00000000-0000-4000-8000-000000000101' },
    response: { id: '00000000-0000-4000-8000-000000000201', enrollmentToken: 'synthetic-example-not-a-live-enrollment-token', expiresAt: '2026-10-25T13:00:00.000Z' },
    responses: { 400: { code: 'machine_invalid_request' }, 401: { code: 'unauthorized' }, 403: { code: 'forbidden' }, 409: { code: 'machine_authority_rejected' }, 503: { code: 'machine_authority_unavailable' } },
  },
  machinesRevoke: { response: { status: 'revoked', writerFenced: false }, responses: { 409: { code: 'machine_authority_rejected' }, 503: { code: 'machine_authority_unavailable' } } },
};
