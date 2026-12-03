import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import { withOperationExamples } from '../../../../../../shared/http/openapi/contractExamples.js';
import { HttpErrorSchema, jsonBody, jsonResponse, pathParameter, writeSecurity } from '../../../../../../shared/http/openapi/contractHelpers.js';
import { middlewareErrorResponses } from '../../../../../../shared/http/openapi/middlewareResponses.js';
import { machineEnrollmentRequestSchema, machineIdentitySchema } from '../requests/MachineAdministrationRequestSchemas.js';
import { machineEnrollmentResponseSchema, machineRevocationResponseSchema } from './MachineAdministrationSchemas.openapi.js';
import { machineAdministrationExamples } from './MachineAdministrationExamples.openapi.js';
import { hostedGuestEnrollmentRequest } from '../requests/HostedGuestEnrollmentRequest.js';

const headers = { 'Cache-Control': { schema: { type: 'string' as const, const: 'no-store' }, description: 'Do not cache operator enrollment or revocation responses.' } };
const code = (value: string, description: string) => ({ ...jsonResponse(z.object({ code: z.literal(value) }), description), headers });
const errors = {
  400: code('machine_invalid_request', 'Invalid UUID or strict enrollment request; userId must contain 1–256 UTF-16 code units without control characters'),
  401: { ...jsonResponse(z.union([z.object({ code: z.literal('unauthorized') }), HttpErrorSchema]), 'Authentication required'), headers: { ...middlewareErrorResponses(401)['401'].headers, ...headers } },
  403: { ...jsonResponse(z.union([z.object({ code: z.literal('forbidden') }), HttpErrorSchema]), 'Admin or owner operator role required; browser writes also require CSRF'), headers },
  404: { description: 'Machine management is disabled or this API host has no mounted machine-management router; the standard Express not-found response is HTML, not an authority rejection.', content: { 'text/html': { schema: { type: 'string' as const } } } },
  409: code('machine_authority_rejected', 'Machine authority rejected; enrollment requires a stopped Computer owned by the requested user and compatible operator profile policy'),
  503: code('machine_authority_unavailable', 'Machine authority temporarily unavailable'),
};
const prerequisites = 'Mounted only when workspace-machines.enabled enables machine management on the API host. An authenticated admin or owner operator is required; ordinary Computer ownership does not authorize these operations. The absent feature returns the normal unmounted-route 404. Machine WebSocket enrollment/proof and callback protocols are separate interfaces.';

export const machineAdministrationHttpContract: HttpApiContract = withOperationExamples({
  router: 'MachineAdministrationRouter', tags: [{ name: 'Machine administration', description: prerequisites }],
  paths: {
    '/azure/initialize-data': { post: { operationId: 'machinesInitializeHostedData', summary: 'Claim initial DATA formatting on one new assignment',
      description: 'One-use authorization for the assigned VM and recorded disk. A lost response consumes the grant. The server denies repeat initialization even when a future disk appears blank.',
      tags: ['Machine administration'], security: [{ azureGuestIdentity: [] }], requestBody: jsonBody(hostedGuestEnrollmentRequest),
      responses: { 201: { ...jsonResponse(z.object({ assignmentId: z.string().check(z.uuid()), filesystemUuid: z.string().check(z.uuid()) }), 'Initialize this new disk once'), headers },
        400: errors[400], 401: code('guest_identity_required', 'Azure bearer credential required'), 403: code('hosted_guest_refused', 'Initialization already claimed or assignment refused'), 404: errors[404], 503: errors[503] } } },
    '/azure/enrollment': { post: { operationId: 'machinesEnrollHostedGuest', summary: 'Exchange the assigned Azure VM identity for a one-use enrollment',
      description: 'Requires the enabled hosted Azure profile, an ARM-observed system-assigned principal and a preparing assignment. Matches its tenant, audience, principal, VM, filesystem and guest release. Issuing a new grant expires the previous unused grant. Only the enrolled agent can subsequently authenticate with its resident key.',
      tags: ['Machine administration'], security: [{ azureGuestIdentity: [] }], requestBody: jsonBody(hostedGuestEnrollmentRequest),
      responses: { 201: { ...jsonResponse(machineEnrollmentResponseSchema, 'Single-use grant for this guest assignment'), headers },
        400: errors[400], 401: code('guest_identity_required', 'Azure bearer credential required'),
        403: code('hosted_guest_refused', 'Identity or assignment refused'), 404: errors[404], 503: errors[503] } } },
    '/enrollments': { post: { operationId: 'machinesCreateEnrollment', summary: 'Issue an operator-authorized machine enrollment', description: prerequisites + ' Returns a one-use expiring enrollment token; token consumption preserves the authority checks and does not adopt an existing installation.', tags: ['Machine administration'], security: writeSecurity, requestBody: jsonBody(machineEnrollmentRequestSchema), responses: { 201: { ...jsonResponse(machineEnrollmentResponseSchema, 'New enrollment; expiresAt is serialized as an ISO timestamp'), headers }, ...errors } } },
    '/{machineId}/revocation': { post: { operationId: 'machinesRevoke', summary: 'Revoke machine control-plane authority', description: prerequisites + ' Revocation is an authority transition only. writerFenced is always false; it is not a disk-writer stop or physical power guarantee.', tags: ['Machine administration'], security: writeSecurity, parameters: [pathParameter('machineId', machineIdentitySchema)], responses: { 200: { ...jsonResponse(machineRevocationResponseSchema, 'Authority revoked without a writer-fence claim'), headers }, ...errors } } },
  },
}, machineAdministrationExamples);
