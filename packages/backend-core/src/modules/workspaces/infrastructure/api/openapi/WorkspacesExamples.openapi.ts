import type { HttpOperationExamples } from '../../../../../shared/http/openapi/contractExamples.js';

const gitRequest = { repoUrl: 'https://github.com/example-org/example-project', runId: 'run-example' };
const identity = { name: 'GAIA Example', email: 'gaia@example.com' };
const artifact = {
  mediaId: 'media-example',
  path: 'artifacts/review.txt',
  fileName: 'review.txt',
  mimeType: 'text/plain',
  fileSize: 24,
  contentHash: 'a'.repeat(64),
  publishedAt: '2026-10-23T12:00:00.000Z',
  lastPublishedForRunId: 'run-example',
};
const workspace = {
  id: '00000000-0000-4000-8000-000000000001',
  userId: 'user-example',
  conversationId: 'conversation-example',
  parentRunId: 'run-example',
  status: 'retained',
  runnerImage: 'gaia-workspace-executor:example',
  runnerProvider: 'docker',
  runnerId: null,
  durable: true,
  generation: 2,
  storageId: 'gaia-workspace-example',
  stateStorageId: 'gaia-workspace-state-example',
  lastActivityAt: '2026-10-23T12:00:00.000Z',
  gui: false,
  vncHostPort: null,
  createdAt: '2026-10-23T11:00:00.000Z',
  finishedAt: '2026-10-23T12:00:00.000Z',
  lastError: null,
  outputs: { artifacts: [artifact] },
  metadata: { filesystemCapabilities: { storage: 'docker-volume', symbolicLinks: true } },
  maxDurationMs: null,
  idleTimeoutMs: null,
};

const guiBinding = {
  workspaceId: '00000000-0000-4000-8000-000000000002', parentRunId: 'run-gui-example', generation: 3,
};
const guiView = {
  viewId: '00000000-0000-4000-8000-000000000003', generation: guiBinding.generation, parentRunId: guiBinding.parentRunId,
};
const guiOperationId = '00000000-0000-4000-8000-000000000004';
const guiInput = { action: 'gui_type', payload: { text: 'Reviewed note: ready to continue.' } };
const guiCommand = { commandId: 'd'.repeat(64), action: guiInput.action, success: true };

export const workspacesExamples: Record<string, HttpOperationExamples> = {
  workspacesAuthorizeIsolatedClone: {
    request: {
      runId: '00000000-0000-4000-8000-000000000002', commandId: 'c'.repeat(64), phase: 'acquire',
      intent: { repoUrl: 'https://github.com/example-org/example-project', branch: 'main', directory: 'repo' },
    },
    response: {
      runId: '00000000-0000-4000-8000-000000000002', parentRunId: 'run-gui-example', generation: 3,
      commandId: 'c'.repeat(64), requestHash: 'de65a4b35f95221cd0fad27e2ab25c89cddad0f7d17643f50fb7e957888f08ca',
      repoUrl: 'https://github.com/example-org/example-project.git', expiresAt: '2026-11-15T12:00:00.000Z',
      token: 'synthetic-repository-read-token',
    },
    responses: {
      400: { code: 'clone_unavailable', error: 'Isolated clone refused' },
      401: { code: 'workspace_run_unauthorized', error: 'Run credential required' },
      403: { code: 'clone_unavailable', error: 'Isolated clone refused' },
      500: { code: 'clone_unavailable', error: 'Isolated clone refused' },
    },
  },
  workspacesAuthorizeIsolatedRemote: {
    request:{runId:'workspace-example',commandId:'c'.repeat(64),action:'git_fetch',phase:'read',
      intent:{repoUrl:'https://github.com/example-org/example-project',branch:'main',cwd:'repo'}},
    response:{runId:'workspace-example',parentRunId:'run-example',generation:3,commandId:'c'.repeat(64),requestHash:'d'.repeat(64),
      action:'git_fetch',phase:'read',repoUrl:'https://github.com/example-org/example-project.git',expiresAt:'2026-11-14T12:00:00.000Z',token:'synthetic-repository-read-token'},
    responses:{400:{code:'remote_git_unavailable',error:'Invalid isolated remote Git request'},
      401:{code:'workspace_run_unauthorized',error:'Run credential required'},403:{code:'remote_git_unavailable',error:'Isolated remote Git refused'},
      500:{code:'remote_git_unavailable',error:'Isolated remote Git refused'}},
  },
  workspacesInspectGuiControl: {
    response: { ...guiBinding, control: { revision: 2, epoch: 1, controller: { kind: 'run' }, pendingInput: null } },
  },
  workspacesSetGuiControl: {
    request: { ...guiView, expectedRevision: 2, target: 'human' },
    response: { ...guiBinding, control: { revision: 3, epoch: 2,
      controller: { kind: 'human', currentView: true }, pendingInput: null } },
    responses: { 409: { code: 'workspace_gui_activity_unresolved' } },
  },
  workspacesSendGuiInput: {
    request: { ...guiView, operationId: guiOperationId, expectedRevision: 3, input: guiInput },
    response: guiCommand,
    responses: { 409: { code: 'workspace_gui_input_unresolved' } },
  },
  workspacesRecoverGuiInput: {
    request: { ...guiView, source: 'operation', epoch: 2, operationId: guiOperationId, input: guiInput },
    response: guiCommand,
    responses: { 409: { code: 'workspace_gui_input_unresolved' } },
  },
  workspacesStreamGuiVideo: { request: guiView },
  workspacesObserveGuiScreenshot: {
    request: { ...guiView, operationId: '00000000-0000-4000-8000-000000000005' },
    response: {
      // Synthetic one-pixel PNG; no desktop pixels, connection details or credentials.
      image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      mimeType: 'image/png',
    },
    responses: { 503: { code: 'workspace_gui_unavailable' } },
  },
  workspacesIssueGithubCredential: {
    response: { token: 'synthetic-github-installation-token', expiresAt: '2026-10-23T13:00:00.000Z' },
  },
  workspacesResolveGithubCommitPolicy: {
    request: gitRequest,
    response: {
      author: identity,
      committer: identity,
      coAuthor: { name: 'Alex Example', email: 'alex@example.com' },
      provenance: { runId: gitRequest.runId, runUrl: 'https://gaia.example/runs/run-example' },
    },
  },
  workspacesRenewRunCredential: {
    request: { generation: 1 },
    response: { runToken: 'synthetic-workspace-run-token', expiresAt: '2026-10-23T13:00:00.000Z', generation: 1 },
    responses: {
      401: { code: 'workspace_renewal_unauthorized' },
      503: { code: 'workspace_renewal_unavailable' },
    },
  },
  workspacesListRuns: {
    response: { workspaces: [workspace], nextCursor: workspace.id },
    responses: { 400: { code: 'workspace_page_invalid' }, 401: { code: 'unauthorized' } },
  },
  workspacesInspectRun: {
    response: workspace,
    responses: { 401: { code: 'unauthorized' }, 404: { code: 'workspace_not_found' } },
  },
  workspacesDeleteRun: {
    responses: {
      401: { code: 'unauthorized' },
      404: { code: 'workspace_not_found' },
      409: { code: 'workspace_delete_conflict', error: 'Workspace files could not be deleted; stop active compute and retry.' },
    },
  },
  workspacesPublishRunArtifact: {
    request: 'Synthetic artifact bytes; send the actual file bytes with matching length and SHA-256 headers.',
    response: artifact,
    responses: {
      503: { error: 'Workspace artifact could not be stored', code: 'workspace_artifact_storage_unavailable', retryable: true },
      504: { error: 'Workspace artifact upload timed out', code: 'workspace_artifact_upload_timeout', retryable: true },
    },
  },
};
