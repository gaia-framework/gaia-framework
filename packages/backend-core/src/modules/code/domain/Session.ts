import { recoverySummary } from './Recovery.js';
import type { ReasoningEffort } from '../../../core/domain/models/llms/LLMSettings.js';
import type { CodeAttachment } from './Attachments.js';

export type Grant = {
  managedRepositoryId?: string;
  id: string;
  name: string;
  source?: string;
  /** Opt-in boundary for spawning related checkouts. No filesystem access by itself. */
  repositoryGroup?: string;
  baseBranches?: string[];
  allowFullAccess?: boolean;
  allowChatCommit?: boolean;
  repositoryPathHash?: string;
  local?: { deviceId: string; handle: string; revision: string; keyFile?: string; registeredFolder?: true; label: string };
  branch: string;
  users: string[];
  test: string;
  publish?: string;
  github?: {
    repository: string;
    credential?: string;
    account?: boolean;
    access?: 'read' | 'contribute' | 'maintain';
    automation?: {
      workflows?: string[];
      logs?: boolean;
      reviews?: boolean;
      releases?: boolean;
      deploymentEnvironments?: string[];
    };
    paired?: boolean;
    allowMerge?: boolean;
    allowChatReady?: boolean;
    allowChatDraft?: boolean;
    allowChatPush?: boolean;
    allowChatMerge?: boolean;
    app?: { appProfile: string; installationId: string; repositoryId: string };
  };
  interactive?: boolean;
  shell?: boolean;
  agentDebug?: boolean;
  browser?: {
    workspace?: boolean;
    origins?: string[];
    workers?: boolean;
    chrome?: {
      id: string;
      label: string;
      owner: string;
      keyFile: string;
      origins: string[];
      allowSelectedHttps?: boolean;
      allowTaskRequests?: boolean;
    }[];
    computers?: string[];
  };
};

export type Routine = {
  id: string;
  name: string;
  targetId: string;
  model?: string;
  requiresPassing?: string;
  kind: 'checks' | 'review' | 'maintenance';
  prompt?: string;
};

export type Config = {
  webOrigin?: string;
  chatUsers?: string[];
  managedRepositories?: {
    owner: string;
    repositoryGroup: string;
    githubOwners?: string[];
    limit?: number;
    test?: string;
    allowFullAccess?: boolean;
    github?: Omit<NonNullable<Grant['github']>, 'repository' | 'app' | 'account' | 'credential'>;
  }[];
  extensions?: {
    id: string;
    targetId: string;
    name: string;
    command: string;
    image: string;
    sandbox?: 'chromium';
  }[];
  access?: import('./CodeAccess.js').AccessPolicy;
  replicateStorage?: boolean;
  requireSynchronousReplica?: boolean;
  routines?: Routine[];
  statusTools?: boolean;
  chatDelegation?: boolean;
  chatTasks?: 'confirm' | 'automatic';
  directory: string;
  image: string;
  model: string;
  models?: string[];
  coordinatorCluster?: string;
  runTimeoutSeconds?: number;
  sessionAutoApproveTools?: string[];
  speech?: boolean;
  speechProviders?: string[];
  accessRenewalSeconds?: number;
  trustedDevices?: Partial<import('./DevicePolicy.js').DevicePolicy>;
  targets: Grant[];
  folderDevices?: {
    owner: string; deviceId: string; label: string; repositoryGroup: string; allowFullAccess?: boolean;
    github?: { owners: string[] } & Omit<NonNullable<Grant['github']>, 'repository' | 'credential' | 'account' | 'app'>;
  }[];
};

export type CodeApproval = {
  id: string;
  summary: string;
  createdAt: string;
  tools: Array<{ name: string; summary: string; detail?: string }>;
};

export type Check = { name: string; output: string; status: 'passed' | 'failed' };

export type Review = {
  revision: string;
  base: string;
  diff: string;
  truncated: boolean;
  files: { path: string; status: string }[];
  checks: Check[];
};

export type SessionPermissions = { debug: boolean; autoApprove: boolean };

export type QuestionItem = {
  id: string;
  text: string;
  options: string[];
  draft?: string;
  skipped?: boolean;
};

export type PendingQuestion = {
  id: string;
  text: string;
  options: string[];
  items?: QuestionItem[];
};

export type SteeringNote = {
  id: string;
  prompt: string;
  at: string;
  status: 'pending' | 'applied' | 'undelivered';
};

export function finishSteering(row: Task) {
  row.steerable = false;
  for (const note of row.history.at(-1)?.steering ?? []) {
    if (note.status === 'pending') note.status = 'undelivered';
  }
}

export type SessionListing = {
  attentionReason?: import('./Recovery.js').Attention;
  failure?: import('./Recovery.js').Failure;
  checkConfigured?: boolean;
  canContinue?: boolean;
  chatOnly?: boolean;
  suggestedTargetId?: string;
  permissions?: SessionPermissions;
  question?: PendingQuestion;
  compaction?: { state: 'compacting' | 'compacted' | 'failed'; at: string };
  id: string;
  owner: string;
  targetId: string;
  title: string;
  repository: string;
  branch: string;
  branchName?: string;
  baseBranch?: string;
  parentTaskId?: string;
  accessMode?: 'read' | 'workspace' | 'full';
  additionalTargetIds?: string[];
  systemLease?: string;
  accessDevice?: string;
  host: string;
  model: string;
  delegation?: 'standard' | 'team';
  agentEdits?: boolean;
  agentWorkspace?: 'shared' | 'isolated';
  reasoningEffort?: ReasoningEffort;
  version: number;
  state: 'running' | 'review' | 'stopping' | 'blocked' | 'stopped' | 'failed';
  updatedAt: string;
  approval?: CodeApproval;
  origin?: string;
  draftId?: string;
  policy: string;
};

export type Task = SessionListing & {
  verification?: { outcome: 'incomplete' | 'unknown' | 'unconfigured'; revision?: string };
  checkAttempts?: { id: string; actor: 'owner'; revision: string; started: string; outcome: string }[];
  steerable?: boolean;
  // Pinned to the operator list at consent. Never silently broaden an existing session.
  autoApprovalScope?: string[];
  debugEvidence?: { label: string; revision: string; jpeg: string }[];
  message: string;
  attempt?: string;
  routine?: { id: string; name: string; kind: Routine['kind']; revision: string };
  queuedPrompt?: string;
  queuedAttachments?: CodeAttachment[];
  queuedModel?: string;
  queuedReasoningEffort?: ReasoningEffort;
  actor?: string;
  conversation?: string;
  run?: string;
  interruptedBase?: string;
  expectedBase?: string;
  pullRequestReady?: boolean;
  mergedSha?: string;
  base?: string;
  staged?: string;
  lastTurn?: { start: string; end: string };
  commitSha?: string;
  commitRevision?: string;
  pushed?: string;
  /** Private review snapshot available only for recovery of a foreground GitHub turn. */
  githubFollowUpReview?: Review;
  interruptedGithubHead?: string;
  pendingPublication?: { op: string; sha: string; action: 'push' | 'draft' | 'ready' | 'merge'; title?: string; standard?: boolean };
  destination?: string;
  pullRequest?: string;
  github?: boolean;
  review?: Review;
  comments: { body: string; path?: string; line?: number; revision: string }[];
  checkpoints: string[];
  /** Absolute index of the first turn in the live tail. Earlier turns are in the journal. */
  historyStart?: number;
  history: {
    attachments?: CodeAttachment[];
    steering?: SteeringNote[];
    activity?: import('./Activity.js').TurnActivity;
    model?: string;
    reasoningEffort?: ReasoningEffort;
    prompt: string;
    summary?: string;
    clarifications?: { question: string; answer?: string }[];
  }[];
};

export class CodeError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// Only an explicit refusal before command execution can authorize a safe retry.
export class CheckNotStarted extends CodeError {
  constructor() { super(409, 'Verification could not start. Check the workspace and try again.'); }
}

export function requireCode(ok: unknown, message = 'Invalid request', status = 400): asserts ok {
  if (!ok) throw new CodeError(status, message);
}

export function field(value: unknown, max = 4000) {
  requireCode(typeof value === 'string' && value.trim() && value.length <= max);
  return value;
}

/** A one-line label only. The worker receives the original, unabridged request. */
export function taskTitle(prompt: unknown) {
  const text = field(prompt).trim().replaceAll('`', '').replaceAll(/\s+/gu, ' ').trim() || 'Code task';
  const limit = 90;
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit);
  const boundary = prefix.lastIndexOf(' ');
  if (boundary >= limit / 2) return prefix.slice(0, boundary) + '…';

  // Long paths and scripts without spaces may cross the limit inside a grapheme.
  const cutoff = new Intl.Segmenter('und').segment(text).containing(limit - 1);
  return text.slice(0, cutoff?.index ?? 0).trimEnd() + '…';
}

export function allowedPath(path: string) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length < 512 &&
    !/[\\:]/.test(path) &&
    !Array.from(path).some((c) => c.codePointAt(0)! < 32) &&
    path
      .split('/')
      .every(
        (part) =>
          !!part &&
          !/^(?:\.{1,2}|\.git|\.env(?:\..*)?|\.ssh|\.npmrc|\.netrc|id_rsa|.*\.(?:key|pem|pfx|p12))$/i.test(
            part,
          ),
      )
  );
}

export function projectSummary(row: SessionListing, includeOrigin = false) {
  const { id, title, repository, branch, host, model, state, version, updatedAt, targetId, origin } = row;
  return {
    ...recoverySummary(row),
    chatOnly: row.chatOnly,
    suggestedTargetId: row.suggestedTargetId,
    permissions: row.permissions,
    accessMode: row.accessMode,
    baseBranch: row.baseBranch,
    parentTaskId: row.parentTaskId,
    approval: row.state === 'running' ? row.approval : undefined,
    question: row.state === 'running' || row.state === 'review' ? row.question : undefined,
    compaction: row.compaction,
    id,
    title,
    repository,
    branch: row.branchName ?? branch,
    host,
    model,
    delegation: row.delegation,
    agentEdits: row.agentEdits,
    agentWorkspace: row.agentWorkspace,
    reasoningEffort: row.reasoningEffort,
    state,
    version,
    updatedAt,
    targetId,
    origin: includeOrigin ? origin : undefined,
    draftId: includeOrigin ? row.draftId : undefined,
  };
}

export function project(row: Task, full: boolean, includeOrigin = false) {
  const summary = projectSummary(row, includeOrigin);
  if (!full) return summary;
  const {
    attempt,
    queuedPrompt,
    queuedAttachments,
    queuedModel,
    queuedReasoningEffort,
    review,
    message,
    comments,
    destination,
    commitSha,
    commitRevision,
    pushed,
    history,
    checkpoints,
  } = row;
  return {
    ...summary,
    checkAttempts: row.checkAttempts,
    steerable: !!row.steerable && row.state === 'running' && !row.approval && !row.routine,
    steering: history.at(-1)?.activity?.id === attempt ? history.at(-1)?.steering : undefined,
    hasLastTurn: !!row.lastTurn,
    debugEvidence: includeOrigin ? undefined : row.debugEvidence,
    routine: row.routine,
    interruptedBase: row.interruptedBase,
    github: row.github,
    pullRequest: row.pullRequest,
    pullRequestReady: row.pullRequestReady,
    mergedSha: row.mergedSha,
    attempt,
    queuedPrompt,
    queuedAttachments,
    queuedModel,
    queuedReasoningEffort,
    review,
    message,
    comments,
    destination,
    commitSha,
    commitRevision,
    pushed,
    history,
    historyStart: row.historyStart ?? 0,
    historyTotal: (row.historyStart ?? 0) + history.length,
    checkpoints,
  };
}
