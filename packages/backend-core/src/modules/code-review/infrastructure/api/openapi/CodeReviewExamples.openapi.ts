import type { HttpOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';

const at = '2026-10-23T12:00:00.000Z';
const limits = {
  maximumChangedFiles: 100,
  maximumFileBytes: 500000,
  maximumFetchedSourceBytes: 10000000,
  maximumChangedLines: 10000,
  maximumEvidenceTokensPerWorkUnit: 24000,
  maximumFilesPerWorkUnit: 10,
  maximumAgentAttempts: 2,
  maximumAgentOutputTokens: 8000,
  maximumFindings: 20,
  maximumInlineComments: 10,
  maximumRepositoryInstructionBytes: 16000,
  maximumRepositoryInstructionTotalBytes: 64000,
  maximumRepositoryInstructionDepth: 5,
  maximumRepositoryInstructionCandidates: 100,
  maximumReportInputTokens: 40000,
  maximumReviewBodyCharacters: 60000,
  maximumSuggestionLines: 20,
  maximumSuggestionBytes: 4000,
};
const policy = {
  version: 1,
  mode: 'advisory',
  model: 'gpt-5',
  evidenceMode: 'refetch',
  verifier: 'required-for-blocking',
  limits,
  generatedPathPatterns: ['**/build/**'],
};
const repository = {
  repositoryId: '123456',
  owner: 'example-org',
  name: 'example-project',
  installationId: '234567',
  appProfile: 'default',
  enabled: true,
  executionServiceUserId: 'service-example',
  policy,
};
const review = {
  id: 'review-example',
  provider: 'github',
  repositoryId: repository.repositoryId,
  pullRequestNumber: 12,
  revision: { baseRevision: 'a'.repeat(40), headRevision: 'b'.repeat(40), mergeBaseRevision: 'c'.repeat(40) },
  effectivePolicyHash: 'd'.repeat(64),
  reviewGeneration: 1,
  status: 'queued',
  coverageStatus: 'complete',
  mode: 'advisory',
  model: 'gpt-5',
  createdAt: at,
  updatedAt: at,
};
export const codeReviewExamples: Record<string, HttpOperationExamples> = {
  codeReviewTriggerFromGithubActions: {
    response: {
      accepted: true,
      reviewId: review.id,
      status: 'queued',
      checkUrl: 'https://github.com/example-org/example-project/pull/12/checks',
    },
  },
  codeReviewListInstallations: {
    response: {
      installations: [
        {
          appProfile: 'default',
          providerInstallationId: '234567',
          providerAccountId: '345678',
          providerAccountLogin: 'example-org',
          providerAccountType: 'Organization',
          repositorySelection: 'selected',
          permissions: { contents: 'read', checks: 'write', pull_requests: 'write' },
          status: 'active',
          statusChangedAt: at,
          installedAt: at,
          lastVerifiedAt: at,
        },
      ],
    },
  },
  codeReviewReconcileInstallations: { response: { activeCount: 2, unavailableCount: 0 } },
  codeReviewListAccessibleRepositories: {
    response: {
      repositories: [
        { repositoryId: repository.repositoryId, owner: repository.owner, name: repository.name, private: true },
      ],
    },
  },
  codeReviewListRepositories: { response: { repositories: [repository] } },
  codeReviewSaveRepository: {
    request: {
      owner: repository.owner,
      name: repository.name,
      installationId: repository.installationId,
      enabled: true,
      executionServiceUserId: repository.executionServiceUserId,
      policy,
    },
  },
  codeReviewListReviews: { response: { reviews: [review] } },
  codeReviewRerun: { response: { review } },
};
export const codeReviewWebhookExamples: Record<string, HttpOperationExamples> = {
  codeReviewReceiveGithubWebhook: {
    request: {
      action: 'created',
      installation: {
        id: 234567,
        account: { id: 345678, login: 'example-org', type: 'Organization' },
        repository_selection: 'selected',
        permissions: { contents: 'read', checks: 'write' },
        created_at: at,
      },
    },
    response: 'Accepted',
    responses: {
      400: 'Invalid webhook request',
      401: 'Unauthorized',
      503: 'Code review is temporarily unavailable',
    },
  },
};
