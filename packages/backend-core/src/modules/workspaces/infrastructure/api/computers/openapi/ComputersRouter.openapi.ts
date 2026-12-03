import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../shared/http/openapi/HttpApiContract.js';
import { withOperationExamples } from '../../../../../../shared/http/openapi/contractExamples.js';
import { HttpErrorSchema, jsonBody, jsonResponse, pathParameter, queryParameter, readSecurity, writeSecurity } from '../../../../../../shared/http/openapi/contractHelpers.js';
import { middlewareErrorResponses } from '../../../../../../shared/http/openapi/middlewareResponses.js';
import { describeTrimmedNonblankText } from '../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';
import { computerCreateRequestSchema, computerIdentitySchema, computerOperationRequestSchema, computerCapacityApprovalRequestSchema,
  computerInitialDispositionRequestSchema, computerPreferenceRequestSchema } from '../requests/ComputerRequestSchemas.js';
import { NativeInitialArmDispositionSchema } from '@gaia-framework/workspace-machine-protocol';
import { computerPageSchema, computerSchema, computerWorkspacePageSchema, computerCapacityPendingReceiptSchema, computerCapacityStatusSchema } from './ComputersSchemas.openapi.js';
import { computersExamples } from './ComputersExamples.openapi.js';

const code = (value: string, description: string) => jsonResponse(z.object({ code: z.literal(value) }), description);
const unauthorized = { ...middlewareErrorResponses(401)['401'], ...jsonResponse(z.union([z.object({ code: z.literal('unauthorized') }), HttpErrorSchema]), 'Authentication required') };
const forbidden = jsonResponse(HttpErrorSchema, 'Authentication policy or browser-session CSRF refused');
const invalid = code('computer_invalid_request', 'Invalid UUID, page, strict request body or normalized Computer name');
const missing = code('computer_not_found', 'Computer is missing, deleted or owned by another user');
const unavailable = code('computer_unavailable', 'Computer management temporarily unavailable');
const conflict = jsonResponse(z.object({ code: z.enum(['computer_conflict', 'computer_has_workspaces', 'computer_operation_conflict', 'workspace_profile_invalid', 'workspace_profile_unavailable', 'workspace_profile_disabled', 'workspace_profile_changed']) }), 'Computer lifecycle, retained workspaces, operation identity or immutable profile policy conflict');
const page = [queryParameter('cursor', computerIdentitySchema.optional()), queryParameter('limit', z.number().int().min(1).max(100).optional(), 'Number-coerced integer from 1 to 100. Runtime also accepts textual coercible forms; repeated query values are subject to the same Number conversion. Defaults to 50.')];
const computerId = pathParameter('computerId', computerIdentitySchema);
const errors = { 400: invalid, 401: unauthorized, 403: forbidden, 503: unavailable };
const capacityHeaders = { 'Cache-Control': { schema: { type: 'string' as const, const: 'no-store' }, description: 'Do not cache owner capacity state or approval.' } };

export const computersHttpContract: HttpApiContract = withOperationExamples({
  router: 'ComputersRouter',
  tags: [{ name: 'Computers', description: 'Authenticated owner-scoped immutable placement and lifecycle management. Compute remains on the configured provider; the control plane is separate.' }],
  paths: {
    '/preference': { put: { operationId: 'computersSetPreference', summary: 'Choose an account or conversation Computer', tags: ['Computers'], security: writeSecurity,
      description: 'A null Computer clears the selected scope. New Runs inherit a conversation selection before the account default. This operation does not start compute.',
      requestBody: jsonBody(computerPreferenceRequestSchema), responses: { 200: jsonResponse(computerPreferenceRequestSchema, 'Saved owner preference'), ...errors, 404: missing } } },
    '/': {
      get: { operationId: 'computersList', summary: 'List owned Computers', description: 'Binds legacy workspaces to their recorded provider before returning an ID-ordered owner page. Includes enabled execution profile IDs for adding a Computer and the configured hosted offers. No authority over another user is granted.', tags: ['Computers'], security: readSecurity, parameters: [...page, queryParameter('conversationId', computerIdentitySchema.optional())], responses: { 200: jsonResponse(computerPageSchema, 'Owned Computer page'), ...errors, 409: conflict } },
      post: { operationId: 'computersCreate', summary: 'Create an owned Computer', description: 'Uses an enabled configured execution profile. Trims the name, limits the result to 80 UTF-16 code units and rejects control characters. With an advertised personalProfiles ID, repeat requests resolve the same Computer for the owner and size. The legacy personalProfile identifies the primary offer. Creating this record makes no Azure calls.', tags: ['Computers'], security: writeSecurity,
        requestBody: jsonBody(computerCreateRequestSchema.extend({ name: describeTrimmedNonblankText(computerCreateRequestSchema.shape.name, 80) })), responses: { 201: jsonResponse(computerSchema, 'Created Computer'), ...errors, 409: conflict } },
    },
    '/{computerId}': { get: { operationId: 'computersInspect', summary: 'Inspect an owned Computer', tags: ['Computers'], security: readSecurity, parameters: [computerId], responses: { 200: jsonResponse(computerSchema, 'Owned Computer; absent defaultProfileId is omitted'), ...errors, 404: missing } } },
    '/{computerId}/workspaces': { get: { operationId: 'computersWorkspaces', summary: 'List owned Computer workspace summaries', description: 'Returns only the explicit management fields. Execution metadata, callback configuration, runner credentials and host ports are excluded.', tags: ['Computers'], security: readSecurity, parameters: [computerId, ...page], responses: { 200: jsonResponse(computerWorkspacePageSchema, 'Filtered owner workspace page'), ...errors, 404: missing, 409: conflict } } },
    '/{computerId}/operations': { post: { operationId: 'computersOperate', summary: 'Apply an idempotent Computer lifecycle operation', description: 'operationId is caller-generated and immutable for the owner/Computer/action tuple. Completed repeats return current Computer, or JSON null for delete. A hosted Stop can withdraw a capacity-blocked start if no Azure allocation exists and no Run or workspace still needs it. Drain closes new admission; stop/delete are provider operations and are not physical-machine power controls or proof of writer fencing.', tags: ['Computers'], security: writeSecurity, parameters: [computerId], requestBody: jsonBody(computerOperationRequestSchema), responses: { 200: jsonResponse(computerSchema.nullable(), 'Updated Computer, or JSON null after delete'), ...errors, 404: missing, 409: conflict } } },
    '/{computerId}/capacity': {
      post: { operationId: 'computersApproveCapacity', summary: 'Approve an immutable closed machine capacity policy',
        description: 'Owner-scoped PostgreSQL machine operation. The saved Computer placement and configured headless profile supply the exact spec. Binds the enrolled machine, assignment, expected Computer revision, protected configuration digest and TOTAL. Rejects gui-v1. Exact repeats return the original approval; conflicting identities or bodies refuse. This durable pending policy closes new legacy admission and retains all possible writers. It does not itself activate native capacity, reconcile inventory, reserve a workspace or authorize cleanup/retry. The separate authenticated native protocol must publish its actual durable ACTIVE before admission. Requires configured machine management; unavailable composition or PostgreSQL failure returns 503. Browser-session writes require normal Origin/CSRF checks.',
        tags: ['Computers'], security: writeSecurity, parameters: [computerId], requestBody: jsonBody(computerCapacityApprovalRequestSchema),
        responses: { 200: { ...jsonResponse(computerCapacityPendingReceiptSchema, 'Original closed pending policy; no native activation authority'), headers: capacityHeaders }, ...errors, 404: missing, 409: conflict } },
      get: { operationId: 'computersInspectCapacity', summary: 'Inspect owned closed machine capacity',
        description: 'Read-only repeatable-read PostgreSQL owner projection. Counts every held writer for the Computer across prior assignments and generations; exact aggregates serialize as decimal strings. Null machine means no current enrolled assignment. Null policy means no approved owner policy. Native active/sealed requires a complete original published READY/commit/ACTIVE chain matching the approved policy and assignment. Active additionally requires the exact current unexpired v3 route, enrolled credential epoch and issued credential; this read model is not a dispatch grant. A label alone, orphan policy, changed route or unmatched assignment stays reconciliation-required with null activation generation. No private approvals, configuration, credentials, inventory or native proof payloads are returned.',
        tags: ['Computers'], security: readSecurity, parameters: [computerId],
        responses: { 200: { ...jsonResponse(computerCapacityStatusSchema, 'Closed owner capacity projection'), headers: capacityHeaders }, ...errors, 404: missing } },
    },
    '/{computerId}/capacity/initial-dispositions': { post: { operationId: 'computersApproveInitialDisposition',
      summary: 'Authorize disposition of one expired uncommitted native initial arm',
      description: 'Authenticated Computer owner only, with normal browser Origin/CSRF checks. Requires configured initial-native machine management and PostgreSQL, a stopped Computer, the exact original already-closed v3 route and no open machine connection. Locks the exact Computer revision, enrolled assignment, registration and sole expired empty challenge; rejects SQL activation generations, reservations, accepted operations, nonterminal workspaces and unsupported authority history. The owner supplies exact original guest arm and previous/next release, configuration and native-policy digests. These express operator intent, not server observation of guest filesystem or physical writer fencing. Retains original registration/policy/challenge history and excludes native capacity until the same enrolled machine authenticates, verifies and completes the separate maintained local operation. Exact repeats return the original disposition; changed identity/body refuses. No ACTIVE, native seal, general cleanup permission or execution authority is synthesized. Both a missing Computer and a Computer belonging to another owner return HTTP 404. Guest consumption requires an authenticated v3 response, not caller-authored JSON.',
      tags: ['Computers'], security: writeSecurity, parameters: [computerId], requestBody: jsonBody(computerInitialDispositionRequestSchema),
      responses: { 200: { ...jsonResponse(NativeInitialArmDispositionSchema, 'Immutable owner disposition; admission remains closed'), headers: capacityHeaders },
        ...errors, 404: missing, 409: conflict } } },
  },
}, computersExamples);
