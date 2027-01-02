export * from './browser/browserAccess';
export * from './review/diff';

export type Scope = 'branch' | 'last' | 'committed' | 'uncommitted' | 'staged' | 'unstaged';

export interface LinkedCheck {
  sessionId: string;
  version: number;
  revision: string;
  requestId: string;
}

export interface CodeExtension {
  id: string;
  targetId: string;
  image: string;
  command: string;
  name: string;
  revision: string;
}

export interface Organization {
  linkedChecks?: LinkedCheck[];
  checkBatch?: LinkedCheck[];
  version: number;
  projects: { id: string; name: string; pinned: boolean }[];
  items: { sessionId: string; projectId?: string; pinned: boolean; archivedVersion?: number; acknowledgedFailureId?: string }[];
}

export interface Discussion {
  messages: { question: string; answer: string }[];
}

export interface RebasePlan {
  head: string;
  base: string;
  target: string;
  commits: number;
  ready: boolean;
  conflicts: { id: string; kind: 'rename' | 'text' | 'binary'; paths: string[] }[];
}

export interface DebugAdapter {
  id: string;
  label: string;
  extensions: string[];
  features: string[];
  modes: string[];
}
export interface DebugVariable {
  name: string;
  value: string;
  reference?: number;
}

export interface DebugState {
  state: 'starting' | 'running' | 'paused' | 'ended' | 'error';
  path: string;
  runtime: string;
  line?: number;
  reason?: string;
  output: string;
  breakpoints: number[];
  frames: { id?: number; name: string; path: string; line: number }[];
  variables: DebugVariable[];
  expanded?: DebugVariable[];
  watches?: DebugVariable[];
  points?: { path: string; line: number; condition?: string }[];
  threads?: { id: number; name: string }[];
  frameId?: number;
  threadId?: number;
  breakOnExceptions?: boolean;
  screenshot?: string;
  browserInput?: boolean;
  viewportWidth?: number;
  viewportHeight?: number;
  exception?: string;
  page?: string;
}

export interface ShellOutput {
  dap?: boolean;
  adapters?: DebugAdapter[];
  debugOnly?: boolean;
  idleTimeoutSeconds?: number;
  debug?: DebugState;
  id: string;
  revision: string;
  sequence: number;
  output: string;
  data?: string;
  offset?: number;
}
import type { Transport, RequestOptions } from '@gaia-framework/core-sdk';
import { stopCodeAttempt } from './stopCodeAttempt';

export interface CodeRoutine {
  requiresPassing?: string;
  prerequisiteMet?: boolean;
  recentRuns?: {
    id: string;
    state: string;
    updatedAt: string;
    savedChecks: 'passed' | 'failed' | 'unknown';
  }[];
  id: string;
  name: string;
  targetId: string;
  model: string;
  revision: string;
  prompt: string;
  kind: 'checks' | 'review' | 'maintenance';
  schedule?: { id: string; nextAt: string; intervalMinutes: number; remaining: number };
}

export type WorkflowStep = Pick<CodeRoutine, 'id' | 'revision'> & { after: string[] };
export interface CodeWorkflow {
  id: string;
  state: 'running' | 'complete' | 'cancelled' | 'blocked';
  steps: (WorkflowStep & {
    state: 'waiting' | 'running' | 'passed' | 'failed' | 'blocked';
    taskId?: string;
  })[];
}

export interface HostedChecks {
  sha: string;
  state: 'pending' | 'passed' | 'failed' | 'unknown';
  checks: Array<{ name: string; status: 'pending' | 'passed' | 'failed' | 'unknown' | 'skipped' }>;
  truncated: boolean;
}

export type DelegationMode = 'standard' | 'team';
export type AgentMessage = {
  id: string;
  role: 'lead' | 'assistant' | 'tool' | 'status';
  text: string;
  at: string;
};

export type AgentMessages = { messages: AgentMessage[]; before?: string };
export type AgentIntegration = 'pending' | 'applied' | 'conflict' | 'discarded';
export type InputKind = 'image' | 'audio' | 'video';
export type CodeAttachment = { id: string; name: string; mimeType: string; size: number };
export type AgentActivity = {
  workspace?: 'shared' | 'isolated';
  integration?: AgentIntegration;
  changes?: { path: string; additions: number; deletions: number; state?: AgentIntegration }[];
  id: string;
  name: string;
  task: string;
  model: string;
  updatedAt: string;
  team?: string;
  status: 'queued' | 'running' | 'completed' | 'stopped' | 'failed';
  summary?: string;
  context?: ContextUsage;
};

export type * from './browser/SharedBrowser';

export interface CodeCapabilities {
  repositoryOptional?: boolean;
  managedRepositories?: boolean;
  webOrigin?: string;
  browserSessions?: boolean;
  pairingComputers?: string[];
  mediaInputs?: Record<string, InputKind[]>;
  delegationModes?: DelegationMode[];
  agentEdits?: boolean;
  sharedAgentEdits?: boolean;
  localAgentEdits?: boolean;
  routines?: boolean;
  workflows?: boolean;
  chatDelegation?: boolean;
  chatTasks?: boolean;
  chatTaskPolicy?: 'confirm' | 'automatic';
  statusTools?: boolean;
  statusAlerts?: boolean;
  statusWorkflows?: boolean;
  ci?: boolean;
  enabled: boolean;
  version: 1;
  canCreate: boolean;
  canPair?: boolean;
  draftScope?: string;
  interactive?: boolean;
  model?: string;
  models?: string[];
  reasoningEfforts?: Record<string, string[]>;
  actions?: string[];
  customBranches?: boolean;
  reviewScopes?: boolean;
  turnModels?: boolean;
  worktreeStatus?: boolean;
  projects?: boolean;
  failureRecovery?: boolean;
  renameSessions?: boolean;
  questions?: boolean;
  groupedQuestions?: boolean;
  steering?: boolean;
  toolApprovals?: boolean;
  sessionPermissions?: boolean;
  linkedChecks?: boolean;
  checkBatches?: boolean;
  ranges?: boolean;
  rebase?: boolean;
  mergePreview?: boolean;
  extensions?: CodeExtension[];
  archive?: boolean;
  sideChat?: boolean;
  vt?: boolean;
  canReview: boolean;
  targets: Array<{
    accessModes?: Array<'read' | 'workspace' | 'full'>;
    baseBranches?: string[];
    relatedTargetIds?: string[];
    githubAccount?: boolean;
    githubRepository?: string;
    githubAccess?: string;
    id: string;
    name: string;
    host: string;
    branch: string;
    local?: boolean;
    shell?: boolean;
    agentDebug?: boolean;
    autoApproveTools?: string[];
    interactive?: boolean;
  }>;
}

export interface CodeSummary {
  attentionReason?: 'question' | 'approval' | 'blocked' | 'failure' | 'none';
  checkConfigured?: boolean;
  canContinue?: boolean;
  failure?: {
    id: string;
    phase: 'setup' | 'execution' | 'verification';
    outcome: 'failed' | 'incomplete' | 'unknown' | 'unconfigured' | 'other';
    revision?: string;
    retryCheck: boolean;
  };
  chatOnly?: boolean;
  suggestedTargetId?: string;
  accessMode?: 'read' | 'workspace' | 'full';
  parentTaskId?: string;
  baseBranch?: string;
  delegation?: DelegationMode;
  agentEdits?: boolean;
  agentWorkspace?: 'shared' | 'isolated';
  permissions?: { debug: boolean; autoApprove: boolean };
  approval?: {
    id: string;
    summary: string;
    createdAt: string;
    tools: { name: string; summary: string; detail?: string }[];
  };
  question?: { id: string; text: string; options: string[]; items?: QuestionItem[] };
  compaction?: { state: 'compacting' | 'compacted' | 'failed'; at: string };
  debugEvidence?: { label: string; revision: string; jpeg: string }[];
  id: string;
  title: string;
  repository: string;
  targetId?: string;
  host: string;
  branch: string;
  origin?: string;
  draftId?: string;
  model: string;
  reasoningEffort?: string;
  state: 'queued' | 'running' | 'stopping' | 'review' | 'blocked' | 'failed' | 'stopped';
  version: number;
  updatedAt: string;
}

export interface CodeEvidence {
  revision: string;
  base?: string;
  diff: string;
  truncated: boolean;
  files?: Array<{ path: string; status: string; previous?: string }>;
  checks: Array<{ name: string; status: 'passed' | 'failed' | 'unknown'; output: string }>;
}

export interface ContextUsage {
  inputTokens: number;
  windowTokens: number;
  reservedOutputTokens: number;
  usableTokens: number;
  accuracy: 'measured' | 'estimated';
  at: string;
}

export interface CodeActivityDetail {
  patch?: string;
  output?: string;
  truncated: boolean;
}

export interface CodeClarification {
  question: string;
  answer?: string;
}

export interface CodeActivity {
  agents?: AgentActivity[];
  context?: ContextUsage;
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  entries: Array<{
    kind: 'progress' | 'tool' | 'reasoning' | 'compaction' | 'clarification';
    id?: string;
    operation?: 'list' | 'read' | 'edit' | 'create' | 'diff' | 'check' | 'debug' | 'report' | 'verify';
    state?: 'running' | 'completed' | 'failed' | 'stopped';
    command?: string;
    path?: string;
    additions?: number;
    deletions?: number;
    hasDetail?: boolean;
    text: string;
    at: string;
  }>;
  omitted?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface CodeSteeringNote {
  id: string;
  at: string;
  prompt: string;
  status: 'pending' | 'applied' | 'undelivered';
}

export interface RelatedTask extends Pick<CodeSummary, 'id' | 'repository' | 'host' | 'branch' | 'state' | 'version'> {
  failureId?: string;
  needsInput?: boolean;
  changedFiles?: number;
  paths?: string[];
  checks?: string[];
  pullRequest?: string;
  pullRequestReady?: boolean;
  mergedSha?: string;
}

export interface CodeSession extends CodeSummary {
  checkAttempts?: { id: string; actor: 'owner'; revision: string; started: string; outcome: string }[];
  githubMonitor?: { status: string; sha: string };
  relatedTasks?: RelatedTask[];
  browserActivity?: import('./browser/SharedBrowser').BrowserActivity;
  routine?: Pick<CodeRoutine, 'id' | 'name' | 'kind' | 'revision'>;
  review?: CodeEvidence;
  attempt?: string;
  steerable?: boolean;
  steering?: CodeSteeringNote[];
  queuedPrompt?: string;
  queuedAttachments?: CodeAttachment[];
  queuedModel?: string;
  queuedReasoningEffort?: string;
  interruptedBase?: string;
  initial?: CodeEvidence;
  destination?: string;
  github?: boolean;
  githubActions?: string[];
  pullRequestReady?: boolean;
  mergedSha?: string;
  pullRequest?: string;
  commitSha?: string;
  commitRevision?: string;
  pushed?: string;
  hasLastTurn?: boolean;
  historyStart?: number;
  historyTotal?: number;
  history?: Array<{
    attachments?: CodeAttachment[];
    steering?: CodeSteeringNote[];
    activity?: CodeActivity;
    model?: string;
    reasoningEffort?: string;
    prompt: string;
    summary?: string;
    clarifications?: CodeClarification[];
  }>;
  checkpoints?: string[];
  comments?: Array<{ body: string; path?: string; line?: number; revision: string }>;
  message?: string;
}

export type CodeHistoryPage = Required<Pick<CodeSession, 'historyStart' | 'historyTotal' | 'history'>>;

/** Navigation hint only. A paired app still has to authorize access to this session. */
export function nativeCodeLink(id: string) {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? 'gaia-code://session/' + id : undefined;
}

function sessionPath(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new TypeError('Invalid session identifier');
  return '/code/sessions/' + id;
}

export type CodeSignInReason = 'stronger_authentication' | 'phishing_resistant' | 'recent_login';

async function signInReason(response: Response): Promise<CodeSignInReason | undefined> {
  if (response.status !== 403) return;
  const reason = (await response.json().catch(() => null))?.reason;
  if (reason === 'recent_login' || reason === 'stronger_authentication' || reason === 'phishing_resistant') {
    return reason;
  }
}

import { CodeSpeechClient } from './speech/CodeSpeechClient';
export * from './speech/CodeSpeechClient';

export type QuestionItem = {
  id: string;
  text: string;
  options: string[];
  draft?: string;
  skipped?: boolean;
};

export type GroupAnswer = { id: string } & ({ answer: string } | { skip: true });

type GithubLevel = 'read' | 'contribute' | 'maintain';
type GithubPreferences = { level: GithubLevel; version: string; repositories: Record<string, GithubLevel>;
  choices: { name: string; repository: string; maximum: GithubLevel; host: string }[] };

/** Keep each chat's pending attachment separate from the next new task. */
export function taskDestination(
  caps: CodeCapabilities | null | undefined,
  selected: CodeSession | undefined,
  selection: string | undefined,
  initial: string,
  attachment: { id: string; target: string } | undefined,
  branch: string,
) {
  const attached = attachment?.id === selected?.id ? attachment?.target : undefined;
  const target = selected?.chatOnly ? attached ?? '@chat' : initial;
  const chatOnly = selected?.chatOnly || (!selection && target === '@chat');
  const chooseTarget = !selection || !!selected?.chatOnly;
  const branchName = chooseTarget && caps?.customBranches ? branch.trim() || undefined : undefined;
  const suggestion = selected?.chatOnly && target === '@chat'
    ? caps?.targets.find(item => item.id === selected.suggestedTargetId) : undefined;
  const targetGrant = caps?.targets.find(item => item.id === selected?.targetId);
  const destination = chooseTarget ? caps?.targets.find(item => item.id === target) : targetGrant;
  return { target, chatOnly, chooseTarget, branchName, suggestion, targetGrant, destination };
}

export type GithubImportChoice = { repository: string; repositoryId: string; branch: string; private: boolean };
export type ManagedRepository = GithubImportChoice & { targetId: string; revision: string; updatedAt: string };
export type GithubCatalog = {
  connected: boolean; available: GithubImportChoice[]; imported: ManagedRepository[];
  limit: number; page: number; hasMore: boolean;
};
export type ManagedAction =
  | { action: 'import'; repository: string; repositoryId: string }
  | { action: 'refresh' | 'remove'; targetId: string; revision: string };

export type CodeDevice = {
  id: string; expiresAt: string; state?: 'pending' | 'trusted'; label?: string; platform?: string;
  verificationCode?: string; lastUsedAt?: string; canStayUntilRemoved?: boolean; untilRemoved?: boolean;
};
export type CodeDeviceProof = { id: string; challenge: string; signature: string };

export class CodeClient {
  readonly speech = new CodeSpeechClient((path, body, options) => this.read(path, body, options));
  constructor(private readonly transport: Transport) {}

  githubRepositories(query: string, page: number, signal?: AbortSignal) {
    const params = new URLSearchParams({ page: String(page), q: query });
    return this.read<GithubCatalog>('/code/github/repositories?' + params, undefined, { signal });
  }

  async manageRepository(action: ManagedAction) {
    const response = await this.request('/code/github/repositories', action);
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.ok !== true) {
      const fallback = 'Could not update repositories. Refresh the list and try again.';
      throw new Error(typeof data?.error === 'string' && data.error.length < 230 ? data.error : fallback);
    }
  }

  githubPreferences(update?: Omit<GithubPreferences, 'choices'>) {
    return this.read<GithubPreferences>('/code/github/preferences', update);
  }

  async capabilities(
    options?: RequestOptions,
    onDenied?: (status: number, reason?: CodeSignInReason) => void,
  ): Promise<CodeCapabilities | null> {
    const result = await this.request('/code/capabilities', undefined, options);
    if ([401, 403, 404].includes(result.status)) {
      if (onDenied) onDenied(result.status, await signInReason(result));
      return null;
    }
    if (!result.ok) throw new Error('Cannot check Code availability');
    const data = await result.json();
    return data?.enabled === true &&
      data.version === 1 &&
      Array.isArray(data.targets) &&
      typeof data.canCreate === 'boolean' &&
      typeof data.canReview === 'boolean'
      ? data
      : null;
  }

  private static sessionListPath(origin?: string, cursor?: string) {
    const query = new URLSearchParams();
    if (origin !== undefined) query.set('origin', origin);
    if (cursor) query.set('cursor', cursor);
    return '/code/sessions' + (query.size ? '?' + query.toString() : '');
  }

  async list(options?: RequestOptions, origin?: string): Promise<CodeSummary[]> {
    const rows = new Map<string, CodeSummary>();
    let cursor: string | undefined;
    do {
      const path = CodeClient.sessionListPath(origin, cursor);
      const page: { sessions: CodeSummary[]; next?: string } = await this.read(path, undefined, options);
      for (const row of page.sessions)
        if ((rows.get(row.id)?.version ?? -1) < row.version) rows.set(row.id, row);
      if (page.next && (typeof page.next !== 'string' || (cursor && page.next >= cursor)))
        throw new Error('Invalid session cursor');
      cursor = page.next;
    } while (cursor);
    return Array.from(rows.values());
  }

  get(id: string, options?: RequestOptions) {
    return this.read<CodeSession>(sessionPath(id), undefined, options);
  }

  async history(id: string, position: { start: number } | { before: number }, options?: RequestOptions) {
    const kind = 'start' in position ? 'start' : 'before';
    const index = 'start' in position ? position.start : position.before;
    if (!Number.isSafeInteger(index) || index < 0) throw new RangeError('Invalid turn number');
    const page = await this.read<CodeHistoryPage>(
      sessionPath(id) + '/history?' + kind + '=' + index,
      undefined,
      options,
    );
    const { historyStart, historyTotal, history } = page;
    if (
      !Number.isSafeInteger(historyStart) ||
      historyStart < 0 ||
      !Number.isSafeInteger(historyTotal) ||
      !Array.isArray(history) ||
      historyStart + history.length > historyTotal ||
      (kind === 'before' ? historyStart + history.length !== index : historyStart !== index)
    )
      throw new Error('Invalid conversation page');
    return page;
  }

  startingBranches(target: string) {
    return this.read<{ branches: string[]; defaultBranch: string; truncated: boolean }>(
      '/code/targets/' + encodeURIComponent(target) + '/branches',
    );
  }

  inspectLocal(target: string, baseBranch?: string, signal?: AbortSignal) {
    return this.read<{ base: string; changed: number; paths: string[]; check: boolean }>(
      '/code/repositories/status?target=' + encodeURIComponent(target) +
        (baseBranch ? '&baseBranch=' + encodeURIComponent(baseBranch) : ''),
      undefined,
      { signal },
    );
  }

  location(id: string) {
    return this.read<{ directory: string }>(sessionPath(id) + '/location');
  }

  create(
    input: {
      delegation?: DelegationMode;
      agentEdits?: boolean;
      agentWorkspace?: 'shared' | 'isolated';
      attachmentIds?: string[];
      requestId: string;
      chatOnly?: boolean;
      targetId?: string;
      expectedBase?: string;
      branchName?: string;
      baseBranch?: string;
      accessMode?: CodeSummary['accessMode'];
      additionalTargetIds?: string[];
      allowDebug?: boolean;
      permissions?: CodeSummary['permissions'];
      prompt: string;
      model?: string;
      reasoningEffort?: string | null;
      origin?: string;
    },
    options?: RequestOptions,
  ) {
    return this.read<CodeSession>('/code/sessions', input, options);
  }

  freshness(id: string, signal?: AbortSignal) {
    return this.read<{ current: boolean; version: number }>(sessionPath(id) + '/freshness', undefined, {
      signal,
    });
  }

  turn(
    id: string,
    input: {
      targetId?: string;
      branchName?: string;
      baseBranch?: string;
      additionalTargetIds?: string[];
      accessMode?: CodeSummary['accessMode'];
      expectedBase?: string;
      githubHead?: string;
      attachmentIds?: string[];
      allowDebug?: boolean;
      permissions?: CodeSummary['permissions'];
      model?: string;
      reasoningEffort?: string | null;
      requestId: string;
      version: number;
      prompt: string;
    },
    options?: RequestOptions,
  ) {
    return this.read<CodeSession>(sessionPath(id) + '/turns', input, options);
  }

  renameSession(id: string, previousTitle: string, title: string) {
    return this.read<CodeSession>(sessionPath(id) + '/rename', { previousTitle, title });
  }

  revokePermissions(id: string, version: number) {
    return this.read<CodeSession>(sessionPath(id) + '/permissions', {
      version,
      permissions: { debug: false, autoApprove: false },
    });
  }

  decideApproval(id: string, approvalId: string, decision: 'approve' | 'reject') {
    return this.read<CodeSession>(sessionPath(id) + '/approval', { approvalId, decision });
  }

  answer(id: string, questionId: string, answer: string | null) {
    const body = answer === null ? { questionId, skip: true } : { questionId, answer };
    return this.read<CodeSession>(sessionPath(id) + '/answer', body);
  }

  answerGroup(id: string, questionId: string, answers: GroupAnswer[]) {
    return this.read<CodeSession>(sessionPath(id) + '/answer', { questionId, answers });
  }

  steer(id: string, input: { requestId: string; attempt: string; prompt: string }, signal?: AbortSignal) {
    const deadline = AbortSignal.timeout(6000);
    return this.read<CodeSession>(sessionPath(id) + '/steer', input, {
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
  }

  queue(
    id: string,
    input: {
      attachmentIds?: string[];
      model?: string;
      reasoningEffort?: string | null;
      requestId: string;
      version: number;
      attempt: string;
      prompt: string;
    },
  ) {
    return this.read<CodeSession>(sessionPath(id) + '/queue', input);
  }

  uploadPart(file: CodeAttachment, offset: number, data: string, signal?: AbortSignal) {
    return this.read<{ offset: number; attachment?: CodeAttachment }>(
      '/code/attachments', { ...file, offset, data }, { signal },
    );
  }

  attachmentPart(session: string, id: string, offset: number, signal?: AbortSignal) {
    const path = sessionPath(session) + '/attachments/' + encodeURIComponent(id) + '?offset=' + offset;
    return this.read<{ offset: number; done: boolean; data: string }>(path, undefined, { signal });
  }

  async watch(id: string, signal: AbortSignal, receive: (session: CodeSession) => void) {
    const response = await this.request(sessionPath(id) + '/stream', undefined, { signal });
    if (!response.ok || !response.body) return;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        if (!buffer.includes('\n\n')) continue;
        buffer = buffer.slice(buffer.lastIndexOf('\n\n') + 2);
        const current = await this.get(id, { signal });
        if (signal.aborted) return;
        receive(current);
        if (current.state !== 'running') return;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  stop(
    id: string,
    input: { requestId: string; version: number; attempt?: string },
    options?: RequestOptions,
  ) {
    return stopCodeAttempt(
      id,
      input,
      (signal) => this.read<CodeSession>(sessionPath(id) + '/stop', input, { ...options, signal }),
      (signal) => this.get(id, { ...options, signal }),
      options?.signal,
    );
  }

  organization(body?: {
    sessionIds?: string[];
    reviews?: Omit<LinkedCheck, 'requestId'>[];
    version: number;
    action: string;
    sessionId?: string;
    projectId?: string | null;
    name?: string;
    pinned?: boolean;
    archived?: boolean;
    failureId?: string;
    acknowledged?: boolean;
    sessionVersion?: number;
  }) {
    return this.read<Organization>('/code/projects', body);
  }

  range(id: string, from: string, to: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ scope: 'range', from, to });
    return this.read<CodeEvidence>(sessionPath(id) + '/diff?' + params, undefined, { signal });
  }

  compare(id: string, scope: Scope, signal?: AbortSignal) {
    return this.read<CodeEvidence>(sessionPath(id) + '/diff?scope=' + encodeURIComponent(scope), undefined, {
      signal,
    });
  }

  discussion(id: string, body?: { question: string; requestId: string }) {
    return this.read<Discussion>(sessionPath(id) + '/side', body);
  }

  workflow(input?: { requestId: string; steps: WorkflowStep[] } | { cancel: string }, signal?: AbortSignal) {
    return this.read<{ workflow?: CodeWorkflow }>('/code/workflow', input, { signal });
  }

  routines() {
    return this.read<{ routines: CodeRoutine[] }>('/code/routines');
  }

  runRoutine(item: CodeRoutine, requestId: string) {
    return this.read<CodeSession>('/code/routines', { id: item.id, revision: item.revision, requestId });
  }

  scheduleRoutine(
    item: CodeRoutine,
    requestId: string,
    decision: { intervalMinutes: number; limit: number } | { cancel: string },
  ) {
    return this.read<{ routines: CodeRoutine[] }>('/code/schedules', {
      id: item.id,
      revision: item.revision,
      requestId,
      ...decision,
    });
  }

  async hostedChecks(id: string, sha: string) {
    const report = await this.read<HostedChecks>(sessionPath(id) + '/ci');
    if (report.sha !== sha) throw new Error('Publication changed');
    return report;
  }

  pairedSessions(disconnectId?: string) {
    return this.read<{ devices: CodeDevice[] }>(
      '/code/devices',
      disconnectId ? { id: disconnectId } : undefined,
    );
  }

  approveDevice(id: string, verificationCode?: string, untilRemoved?: boolean) {
    return this.read<{ devices: CodeDevice[] }>('/code/devices/approve', { id, verificationCode, untilRemoved });
  }

  devicePolicy() {
    return this.read<{ enabled: boolean; idleDays: number; allowUntilRemoved: boolean }>('/code/devices/policy');
  }

  enrollBrowser(publicKey: string) {
    return this.read<{ id: string; verificationCode: string; expiresAt: string }>('/code/devices/enroll',
      { publicKey, platform: 'web', label: 'Web browser' });
  }

  challenge(id: string) {
    return this.read<{ challenge: string }>('/code/devices/challenge', { id });
  }

  resumeDevice(proof: CodeDeviceProof) {
    return this.read<{ token: string; expiresAt: string; renewable: false }>('/code/devices/resume', proof);
  }

  forgetDevice(proof: CodeDeviceProof) {
    return this.read('/code/devices/forget', proof);
  }

  pair(computerId?: string) {
    return this.read<{ code: string; expiresAt: string }>('/code/pairings', computerId ? { computerId } : {});
  }

  exchange(code: string) {
    return this.read<{ token: string; expiresAt: string; renewable?: boolean }>('/code/exchange', { code });
  }

  renew(signal?: AbortSignal) {
    return this.read<{ expiresAt: string; renewable: boolean }>('/code/renew', {}, { signal });
  }

  agentMessages(id: string, activity: string, agent: string, before?: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ activity });
    if (before) query.set('before', before);
    return this.read<AgentMessages>(
      sessionPath(id) + '/agents/' + encodeURIComponent(agent) + '?' + query.toString(),
      undefined,
      { signal },
    );
  }

  activityDetail(id: string, entryId: string, signal?: AbortSignal) {
    return this.read<CodeActivityDetail>(
      sessionPath(id) + '/activity/' + encodeURIComponent(entryId),
      undefined,
      { signal },
    );
  }

  logout() {
    return this.read('/code/logout', {});
  }

  action(
    id: string,
    body: {
      version: number;
      requestId: string;
      action: string;
      failureId?: string;
      revision: string;
      body?: string;
      path?: string;
      line?: number;
      hunk?: string;
      checkpoint?: string;
    },
  ) {
    return this.read<CodeSession>(sessionPath(id) + '/actions', body);
  }

  preview(id: string, checkpoint: string) {
    return this.read<CodeEvidence>(
      sessionPath(id) + '/restore-preview?checkpoint=' + encodeURIComponent(checkpoint),
    );
  }

  async filePage(id: string, query: string, cursor?: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ limit: '250', q: query });
    if (cursor) params.set('cursor', cursor);
    const page = await this.read<{ files: string[]; next?: string }>(
      sessionPath(id) + '/tree?' + params,
      undefined,
      { signal },
    );
    if (
      !Array.isArray(page.files) ||
      (page.next && (typeof page.next !== 'string' || page.next === cursor || !page.files.length))
    )
      throw new Error('Invalid file page');
    return page;
  }

  tree(id: string) {
    return this.read<{ files: string[] }>(sessionPath(id) + '/tree');
  }

  mergePreview(id: string, path: string, signal?: AbortSignal) {
    return this.read<{
      path: string;
      revision: string;
      mergeRevision: string;
      base: string;
      ours: string;
      theirs: string;
      merged: string;
      conflicts: number;
    }>(sessionPath(id) + '/file?merge=target&path=' + encodeURIComponent(path), undefined, { signal });
  }

  file(id: string, path: string, signal?: AbortSignal) {
    return this.read<{ path: string; content: string; revision: string }>(
      sessionPath(id) + '/file?path=' + encodeURIComponent(path),
      undefined,
      { signal },
    );
  }

  save(
    id: string,
    body: {
      version: number;
      requestId: string;
      path: string;
      content: string;
      revision: string;
      remove?: boolean;
      mergeRevision?: string;
    },
  ) {
    return this.read<CodeSession>(sessionPath(id) + '/file', body);
  }

  rebase(
    id: string,
    input?: {
      head: string;
      base: string;
      target: string;
      version: number;
      revision: string;
      requestId: string;
      choices: { id: string; side: 'target' | 'task' }[];
      apply: boolean;
    },
  ) {
    return this.read<RebasePlan | CodeSession>(sessionPath(id) + '/rebase', input);
  }

  browser(id: string, body: import('./browser/SharedBrowser').BrowserPacket, signal?: AbortSignal) {
    return this.read<import('./browser/SharedBrowser').BrowserResponse>(sessionPath(id) + '/browser', body, { signal });
  }

  shell(
    id: string,
    body: {
      op: 'open' | 'read' | 'line' | 'interrupt' | 'close' | 'keys' | 'resize' | 'debug';
      debugOnly?: boolean;
      action?: string;
      path?: string;
      runtime?: string;
      lines?: number[];
      mode?: string;
      breakpointPath?: string;
      conditions?: string[];
      frameId?: number;
      threadId?: number;
      reference?: number;
      enabled?: boolean;
      expression?: string;
      x?: number;
      y?: number;
      operation?: 'text' | 'key' | 'scroll' | 'reload' | 'back' | 'forward' | 'resize';
      width?: number;
      height?: number;
      text?: string;
      key?: string;
      deltaX?: number;
      deltaY?: number;
      keys?: string;
      cols?: number;
      rows?: number;
      vt?: boolean;
      offset?: number;
      id?: string;
      version?: number;
      sequence?: number;
      line?: string;
    },
    signal?: AbortSignal,
  ) {
    return this.read<ShellOutput>(sessionPath(id) + '/shell', body, { signal });
  }

  command(
    id: string,
    body: {
      version: number;
      requestId: string;
      command: string;
      extensionId?: string;
      extensionRevision?: string;
    },
  ) {
    return this.read<{ output: string; exitCode: number; session: CodeSession }>(
      sessionPath(id) + '/terminal',
      body,
    );
  }

  private async read<T>(path: string, body?: object, options?: RequestOptions): Promise<T> {
    const response = await this.request(path, body, options);
    if (!response.ok)
      throw Object.assign(
        new Error(
          response.status === 409
            ? 'This session changed. Refresh before trying again.'
            : 'Code session unavailable.',
        ),
        { status: response.status, signInReason: await signInReason(response) },
      );
    return response.json();
  }

  private request(path: string, body?: object, options?: RequestOptions) {
    const headers = new Headers(options?.headers);
    if (body) headers.set('Content-Type', 'application/json');
    return this.transport.request(
      path,
      {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: options?.signal,
      },
      options?.token,
    );
  }
}
export { watchLocalReview, type LocalReviewState } from './review/LocalReview';
