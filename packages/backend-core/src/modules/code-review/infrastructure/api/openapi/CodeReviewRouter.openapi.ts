import { withOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';
import { codeReviewExamples } from './CodeReviewExamples.openapi.js';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../shared/http/openapi/contractHelpers.js';

const timestamp = z.iso.datetime();
const reviewStatus = z.enum([
  'queued',
  'loading_source',
  'reviewing',
  'validating',
  'publishing',
  'cancelling',
  'failing',
  'completed',
  'failed',
  'cancelled',
  'superseded',
]);
const review = z
  .object({
    id: z.string(),
    provider: z.literal('github'),
    repositoryId: z.string(),
    pullRequestNumber: z.number(),
    revision: z.object({ baseRevision: z.string(), headRevision: z.string(), mergeBaseRevision: z.string() }),
    effectivePolicyHash: z.string(),
    reviewGeneration: z.number(),
    status: reviewStatus,
    coverageStatus: z.enum(['complete', 'partial']),
    mode: z.enum(['advisory', 'blocking']),
    model: z.string(),
    checkRunId: z.string().nullish(),
    reviewUrl: z.string().nullish(),
    errorCode: z.string().nullish(),
    supersededByReviewId: z.string().nullish(),
    createdAt: timestamp,
    startedAt: timestamp.nullish(),
    completedAt: timestamp.nullish(),
    updatedAt: timestamp,
  })
  .meta({ id: 'CodeReviewReview' });
const limits = z.object({
  maximumChangedFiles: z.number(),
  maximumFileBytes: z.number(),
  maximumFetchedSourceBytes: z.number(),
  maximumChangedLines: z.number(),
  maximumEvidenceTokensPerWorkUnit: z.number(),
  maximumFilesPerWorkUnit: z.number(),
  maximumAgentAttempts: z.number(),
  maximumAgentOutputTokens: z.number(),
  maximumFindings: z.number(),
  maximumInlineComments: z.number(),
  maximumRepositoryInstructionBytes: z.number(),
  maximumRepositoryInstructionTotalBytes: z.number(),
  maximumRepositoryInstructionDepth: z.number(),
  maximumRepositoryInstructionCandidates: z.number(),
  maximumReportInputTokens: z.number(),
  maximumReviewBodyCharacters: z.number(),
  maximumSuggestionLines: z.number(),
  maximumSuggestionBytes: z.number(),
});
const policy = z
  .object({
    version: z.number(),
    mode: z.enum(['advisory', 'blocking']),
    model: z.string(),
    evidenceMode: z.enum(['refetch', 'encrypted-snapshot']),
    verifier: z.enum(['required-for-blocking', 'always', 'disabled']),
    limits,
    generatedPathPatterns: z.array(z.string()),
  })
  .meta({ id: 'CodeReviewPolicy' });
const repositorySettings = z.object({
  repositoryId: z.string(),
  owner: z.string(),
  name: z.string(),
  installationId: z.string(),
  appProfile: z.string(),
  enabled: z.boolean(),
  executionServiceUserId: z.string(),
  policy,
});
const installation = z.object({
  appProfile: z.string(),
  providerInstallationId: z.string(),
  providerAccountId: z.string(),
  providerAccountLogin: z.string(),
  providerAccountType: z.string(),
  repositorySelection: z.enum(['all', 'selected']),
  permissions: z.record(z.string(), z.string()),
  status: z.enum(['active', 'suspended', 'deleted']),
  statusChangedAt: timestamp,
  installedAt: timestamp,
  suspendedAt: timestamp.nullish(),
  deletedAt: timestamp.nullish(),
  lastVerifiedAt: timestamp.nullish(),
});
const adminErrors = errorResponses(401, 403, 503);

export const codeReviewHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'CodeReviewRouter',
    tags: [
      {
        name: 'Code review',
        description:
          'Repository administration requires administrator authorization. GitHub Actions triggers use dedicated OIDC validation.',
      },
    ],
    components: {
      securitySchemes: {
        githubActionsOidc: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description:
            'GitHub Actions OIDC identity verified for issuer, audience, repository/workflow authority and replay protection.',
        },
      },
    },
    paths: {
      '/triggers/github-actions': {
        post: {
          operationId: 'codeReviewTriggerFromGithubActions',
          summary: 'Request a code review from GitHub Actions',
          tags: ['Code review'],
          security: [{ githubActionsOidc: [] }],
          requestBody: jsonBody(
            z
              .object({ pullRequestNumber: z.number().int().positive(), eventAction: z.string().min(1).max(64) })
              .strict(),
            { pullRequestNumber: 12, eventAction: 'synchronize' },
          ),
          responses: {
            202: jsonResponse(
              z.discriminatedUnion('accepted', [
                z.object({ accepted: z.literal(false), reason: z.string().optional() }),
                z.object({
                  accepted: z.literal(true),
                  reviewId: z.string().optional(),
                  status: reviewStatus.optional(),
                  checkUrl: z.string().optional(),
                }),
              ]),
              'Review accepted or deliberately skipped',
            ),
            ...errorResponses(400, 401, 403, 503),
          },
        },
      },
      '/admin/installations': {
        get: {
          operationId: 'codeReviewListInstallations',
          summary: 'List code-review GitHub App installations',
          tags: ['Code review'],
          security: readSecurity,
          responses: {
            200: jsonResponse(z.object({ installations: z.array(installation) }), 'Installations'),
            ...adminErrors,
          },
        },
      },
      '/admin/installations/reconcile': {
        post: {
          operationId: 'codeReviewReconcileInstallations',
          summary: 'Reconcile code-review GitHub App installations',
          tags: ['Code review'],
          security: writeSecurity,
          responses: {
            200: jsonResponse(
              z.object({ activeCount: z.number(), unavailableCount: z.number() }),
              'Reconciliation counts',
            ),
            ...adminErrors,
          },
        },
      },
      '/admin/installations/{installationId}/repositories': {
        get: {
          operationId: 'codeReviewListAccessibleRepositories',
          summary: 'List repositories accessible to an installation',
          tags: ['Code review'],
          security: readSecurity,
          parameters: [pathParameter('installationId')],
          responses: {
            200: jsonResponse(
              z.object({
                repositories: z.array(
                  z.object({ repositoryId: z.string(), owner: z.string(), name: z.string(), private: z.boolean() }),
                ),
              }),
              'Accessible repositories',
            ),
            ...adminErrors,
          },
        },
      },
      '/admin/repositories': {
        get: {
          operationId: 'codeReviewListRepositories',
          summary: 'List configured code-review repositories',
          tags: ['Code review'],
          security: readSecurity,
          responses: {
            200: jsonResponse(z.object({ repositories: z.array(repositorySettings) }), 'Repository settings'),
            ...adminErrors,
          },
        },
      },
      '/admin/repositories/{repositoryId}': {
        put: {
          operationId: 'codeReviewSaveRepository',
          summary: 'Save repository review settings',
          description:
            'Enabling requires an active service user and accessible repository/installation identity. Disabling an existing binding may reuse its existing policy.',
          tags: ['Code review'],
          security: writeSecurity,
          parameters: [pathParameter('repositoryId', z.string().regex(/^\d+$/))],
          requestBody: jsonBody(
            z.object({
              owner: z.string(),
              name: z.string(),
              installationId: z.string().regex(/^\d+$/),
              enabled: z.boolean(),
              executionServiceUserId: z.string(),
              policy: policy.extend({ evidenceMode: z.literal('refetch') }).optional(),
            }),
          ),
          responses: { 204: { description: 'Settings saved' }, ...adminErrors, ...errorResponses(400) },
        },
      },
      '/admin/reviews': {
        get: {
          operationId: 'codeReviewListReviews',
          summary: 'List recent code reviews',
          tags: ['Code review'],
          security: readSecurity,
          parameters: [queryParameter('limit', z.coerce.number().int().min(1).max(100).default(50))],
          responses: {
            200: jsonResponse(z.object({ reviews: z.array(review) }), 'Recent reviews'),
            ...adminErrors,
            ...errorResponses(400),
          },
        },
      },
      '/admin/reviews/{reviewId}/cancel': {
        post: {
          operationId: 'codeReviewCancel',
          summary: 'Cancel a code review',
          tags: ['Code review'],
          security: writeSecurity,
          parameters: [pathParameter('reviewId')],
          responses: {
            204: { description: 'Review cancelled' },
            404: { description: 'No cancellable review found; empty body' },
            ...adminErrors,
          },
        },
      },
      '/admin/reviews/{reviewId}/rerun': {
        post: {
          operationId: 'codeReviewRerun',
          summary: 'Rerun a code review against the current pull request',
          tags: ['Code review'],
          security: writeSecurity,
          parameters: [pathParameter('reviewId')],
          responses: {
            202: jsonResponse(z.object({ review }), 'Review accepted'),
            ...adminErrors,
            ...errorResponses(400),
          },
        },
      },
    },
  },
  codeReviewExamples,
);
