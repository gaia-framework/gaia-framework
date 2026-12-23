import { workspaceGuiPaths } from './WorkspaceGuiOperations.openapi.js';
import { WorkspaceGitRemoteRequestSchema, WorkspaceGitRemoteApprovalSchema } from '../requests/WorkspaceGitRemoteRequest.js';
import { WorkspaceGitCloneRequestSchema, WorkspaceGitCloneApprovalSchema } from '../requests/WorkspaceGitCloneRequest.js';
import { withOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';
import { workspacesExamples } from './WorkspacesExamples.openapi.js';
import { WORKSPACE_V2_MEDIA_TYPE } from '../WorkspaceReadRepresentation.js';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  HttpErrorSchema,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../shared/http/openapi/contractHelpers.js';
import {
  workspaceArtifactSchema,
  workspaceCredentialRenewalSchema,
  workspaceRenewedCredentialSchema,
  workspaceRunPageSchema,
  workspaceRunSchema,
  workspaceV2RunPageSchema,
  workspaceV2RunSchema,
} from './WorkspacesSchemas.openapi.js';

function workspaceReadResponse(legacy: z.ZodType, current: z.ZodType, description: string) {
  return {
    description,
    headers: { Vary: { description: 'Workspace representation depends on Accept.', schema: { type: 'string' as const } } },
    content: { 'application/json': { schema: legacy }, [WORKSPACE_V2_MEDIA_TYPE]: { schema: current } },
  };
}

const noWorkspaceRepresentation = { description: 'The Accept header excludes the supported workspace representations.' };

const identity = z.object({ name: z.string(), email: z.string() });
const gitRequest = z.object({ repoUrl: z.string(), runId: z.string() });
const codeError = (code: string, description: string) => jsonResponse(z.object({ code: z.literal(code) }), description);
const notFound = codeError('workspace_not_found', 'Workspace is absent, non-durable, or belongs to another user');
const unauthorized = jsonResponse(z.union([z.object({ code: z.literal('unauthorized') }), HttpErrorSchema]), 'Authentication required');
const isolatedRemoteHeaders = { 'Cache-Control': { schema: { type: 'string' as const, const: 'no-store' },
  description: 'Do not cache command-scoped Git credentials, authorization or refusal responses.' } };

export const workspacesHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'WorkspacesRouter',
    tags: [
      { name: 'Workspaces', description: 'Run-scoped executor callbacks and owner-authenticated durable workspace lifecycle.' },
    ],
    paths: {
      ...workspaceGuiPaths,
      '/github/isolated-remote': {
        post: {
          operationId: 'workspacesAuthorizeIsolatedRemote',
          summary: 'Authorize an original isolated fetch or push command',
          description: 'The active local Docker or protected machine supervisor presents its current runner credential. The supervisor binds the request to the running command and its journal hash. A read can obtain the parent Run and generation or confirm an existing pair. Write and delivery require that pair. Write is available only for push. Delivery rechecks access and returns no token.',
          tags: ['Workspaces'],
          security: [{ workspaceRunToken: [] }],
          requestBody: jsonBody(WorkspaceGitRemoteRequestSchema),
          responses: {
            200: { ...jsonResponse(WorkspaceGitRemoteApprovalSchema, 'Current command-bound Git authorization'), headers: isolatedRemoteHeaders },
            400: { ...jsonResponse(z.object({ code: z.literal('remote_git_unavailable'), error: z.string() }), 'Malformed request or invalid repository'), headers: isolatedRemoteHeaders },
            401: { ...jsonResponse(z.object({ code: z.enum(['workspace_run_unauthorized', 'remote_git_unavailable']), error: z.string() }), 'Missing Run credential or authentication refused by the credential authority'), headers: isolatedRemoteHeaders },
            403: { ...jsonResponse(z.object({ code: z.literal('remote_git_unavailable'), error: z.string() }), 'Current command, owner, repository or control authority refused'), headers: isolatedRemoteHeaders },
            500: { ...jsonResponse(z.object({ code: z.literal('remote_git_unavailable'), error: z.string() }), 'Credential authority unavailable'), headers: isolatedRemoteHeaders },
          },
        },
      },
      '/github/isolated-clone': {
        post: {
          operationId: 'workspacesAuthorizeIsolatedClone', summary: 'Authorize an original isolated clone command',
          description: 'Requires the current local Docker or protected machine supervisor credential and the exact running command journal. Local Docker accepts nested destinations up to 4096 characters with each path component limited to 255. Machine destinations remain limited to 255 characters. Acquisition forbids caller parent/generation fields and returns a repository read token. Delivery binds the original parent and generation, revalidates current repository/control authority, and returns no token. Structural validation does not grant command or repository authority.',
          tags: ['Workspaces'], security: [{ workspaceRunToken: [] }],
          requestBody: jsonBody(WorkspaceGitCloneRequestSchema),
          responses: {
            200: { ...jsonResponse(WorkspaceGitCloneApprovalSchema, 'Current clone authorization; only acquisition returns a provider credential'), headers: isolatedRemoteHeaders },
            400: { ...jsonResponse(z.object({ code: z.literal('clone_unavailable'), error: z.string() }), 'Malformed clone request or invalid repository'), headers: isolatedRemoteHeaders },
            401: { ...jsonResponse(z.object({ code: z.enum(['workspace_run_unauthorized', 'clone_unavailable']), error: z.string() }), 'Missing or refused Run credential'), headers: isolatedRemoteHeaders },
            403: { ...jsonResponse(z.object({ code: z.literal('clone_unavailable'), error: z.string() }), 'Current command, owner, repository or control authority refused'), headers: isolatedRemoteHeaders },
            500: { ...jsonResponse(z.object({ code: z.literal('clone_unavailable'), error: z.string() }), 'Credential authority unavailable'), headers: isolatedRemoteHeaders },
          },
        },
      },
      '/github/token': {
        post: {
          operationId: 'workspacesIssueGithubCredential',
          summary: 'Issue a Run-scoped GitHub credential',
          description: 'Compatibility route for Kubernetes and older machine placements. Standalone Docker and protected machine supervisors must use the command-bound clone, fetch and push routes instead.',
          tags: ['Workspaces'],
          security: [{ workspaceRunToken: [] }],
          requestBody: jsonBody(gitRequest.extend({ purpose: z.enum(['clone', 'push']) }), {
            repoUrl: 'https://github.com/example/project',
            runId: 'run-example',
            purpose: 'clone',
          }),
          responses: {
            200: jsonResponse(
              z.object({ token: z.string(), expiresAt: z.iso.datetime().optional() }),
              'Short-lived GitHub credential; expiresAt is omitted when unavailable',
            ),
            ...errorResponses(400, 401, 403, 500),
          },
        },
      },
      '/github/commit-policy': {
        post: {
          operationId: 'workspacesResolveGithubCommitPolicy',
          summary: 'Resolve commit identity and provenance',
          tags: ['Workspaces'],
          security: [{ workspaceRunToken: [] }],
          requestBody: jsonBody(gitRequest),
          responses: {
            200: jsonResponse(
              z.object({
                author: identity,
                committer: identity,
                coAuthor: identity,
                provenance: z.object({ runId: z.string(), runUrl: z.string().optional() }),
              }),
              'Commit policy',
            ),
            ...errorResponses(400, 401, 403, 500),
          },
        },
      },
      '/runs/{runId}/credentials/renew': {
        post: {
          operationId: 'workspacesRenewRunCredential',
          summary: 'Renew the current executor generation access credential',
          description: 'Requires the opaque renewal credential and a positive safe integer generation. The renewal credential is bound to this workspace and active generation; a user access token does not grant renewal authority.',
          tags: ['Workspaces'],
          security: [{ workspaceRenewalToken: [] }],
          parameters: [pathParameter('runId')],
          requestBody: jsonBody(workspaceCredentialRenewalSchema),
          responses: {
            200: jsonResponse(workspaceRenewedCredentialSchema, 'Refreshed Run access credential for the same generation'),
            401: codeError('workspace_renewal_unauthorized', 'Missing, invalid, expired, or revoked renewal authority; invalid generation'),
            503: {
              ...codeError('workspace_renewal_unavailable', 'Renewal temporarily unavailable'),
              headers: { 'Retry-After': { schema: { type: 'string', const: '5' }, description: 'Retry after five seconds.' } },
            },
          },
        },
      },
      '/runs': {
        get: {
          operationId: 'workspacesListRuns',
          summary: 'List the authenticated owner durable workspaces',
          description: 'Lists non-deleted durable workspaces, including active and retained states, ordered by workspace ID. Continue with nextCursor when present.',
          tags: ['Workspaces'],
          security: readSecurity,
          parameters: [
            queryParameter('cursor', z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/), 'Lowercase workspace UUID returned as nextCursor.'),
            queryParameter('limit', z.string().regex(/^(?:0{0,2}[1-9]|0?[1-9]\d|100)$/), 'Decimal integer from 1 to 100, at most three digits. Defaults to 50.'),
          ],
          responses: {
            200: workspaceReadResponse(workspaceRunPageSchema, workspaceV2RunPageSchema,
              'Owned durable workspace page. Default JSON lists Docker. Request the v2 representation to list every provider.'),
            406: noWorkspaceRepresentation,
            400: codeError('workspace_page_invalid', 'Invalid cursor or limit'),
            401: unauthorized,
            ...errorResponses(403),
          },
        },
      },
      '/runs/{runId}': {
        get: {
          operationId: 'workspacesInspectRun',
          summary: 'Inspect an owned durable workspace',
          tags: ['Workspaces'],
          security: readSecurity,
          parameters: [pathParameter('runId')],
          responses: {
            200: workspaceReadResponse(workspaceRunSchema, workspaceV2RunSchema,
              'Owned durable workspace. Default JSON represents Docker. Request the v2 representation for other providers.'),
            406: noWorkspaceRepresentation,
            401: unauthorized,
            ...errorResponses(403),
            404: notFound,
          },
        },
        delete: {
          operationId: 'workspacesDeleteRun',
          summary: 'Delete retained workspace files',
          description: 'Requires an owned durable workspace in retained or deleting state. An already deleted workspace succeeds. Active compute or storage deletion failures return a conflict for a later retry.',
          tags: ['Workspaces'],
          security: writeSecurity,
          parameters: [pathParameter('runId')],
          responses: {
            204: { description: 'Workspace files deleted' },
            401: unauthorized,
            ...errorResponses(403),
            404: notFound,
            409: jsonResponse(z.object({ code: z.literal('workspace_delete_conflict'), error: z.string() }), 'Stop active compute and retry workspace deletion'),
          },
        },
      },
      '/runs/{runId}/artifacts': {
        post: {
          operationId: 'workspacesPublishRunArtifact',
          summary: 'Publish a binary artifact from a workspace Run',
          tags: ['Workspaces'],
          security: [{ workspaceRunToken: [] }],
          description:
            'Streams bytes to private staging, checks the declared length and SHA-256, then publishes to GAIA media. The URI-encoded artifact path must resolve under artifacts/. Display names are URI encoded. The configured file limit defaults to 100 MiB; invalid metadata and quota excess return 422. Republishing identical content is idempotent and records the controlling Run in lastPublishedForRunId when present.',
          parameters: [
            pathParameter('runId'),
            {
              name: 'x-gaia-artifact-path',
              in: 'header',
              required: true,
              schema: { type: 'string', maxLength: 512 },
              description: 'URI-encoded relative workspace path under artifacts/.',
            },
            {
              name: 'x-gaia-artifact-display-name',
              in: 'header',
              schema: { type: 'string', maxLength: 512 },
              description: 'Optional URI-encoded display name.',
            },
            { name: 'x-gaia-artifact-mime', in: 'header', required: true, schema: { type: 'string', maxLength: 512 } },
            {
              name: 'x-gaia-artifact-length',
              in: 'header',
              required: true,
              schema: { type: 'string', maxLength: 512 },
              description: 'Parsed as a Number; must be a positive safe integer exact byte count within the configured limit.',
            },
            {
              name: 'x-gaia-artifact-sha256',
              in: 'header',
              required: true,
              schema: { type: 'string', pattern: '^[a-fA-F0-9]{64}$' },
            },
          ],
          requestBody: {
            required: true,
            content: { 'application/vnd.gaia.workspace-artifact': { schema: { type: 'string', format: 'binary' } } },
          },
          responses: {
            201: jsonResponse(workspaceArtifactSchema, 'Published artifact'),
            ...errorResponses(400, 401, 403, 409, 422, 503, 504),
          },
        },
      },
    },
  },
  workspacesExamples,
);
