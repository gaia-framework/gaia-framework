import type { CodeClient, CodeSession } from '@gaia-framework/code-preview-client';
import type { DraftAttachment } from '../attachments/transfer';

type Guidance = { id: string; attempt: string; prompt: string };
export type SteeringRequest = Guidance & { requestId: string };

// Progress changes the session version. A retry still belongs to the same turn.
export function prepareSteering(previous: SteeringRequest | undefined, draft: Guidance, newId: () => string) {
  if (previous?.id === draft.id && previous.attempt === draft.attempt && previous.prompt === draft.prompt)
    return previous;
  return { ...draft, requestId: newId() };
}

export function hasSteeringReceipt(
  session: Pick<CodeSession, 'id' | 'attempt' | 'steering' | 'history'>,
  request: SteeringRequest,
) {
  if (session.id !== request.id) return false;
  const current = session.attempt === request.attempt ? session.steering : undefined;
  const notes = current ?? session.history?.find((turn) => turn.activity?.id === request.attempt)?.steering;
  return !!notes?.some((note) => note.id === request.requestId && note.prompt === request.prompt.trim());
}

export type WorkspaceOptions = {
  accessMode?: 'read' | 'workspace' | 'full';
  baseBranch?: string;
  additionalTargetIds?: string[];
};

type Submission = WorkspaceOptions & {
  githubHead?: string;
  delegation?: 'standard' | 'team';
  agentEdits?: boolean;
  agentWorkspace?: 'shared' | 'isolated';
  attachmentIds?: string[];
  permissions?: { debug: boolean; autoApprove: boolean };
  allowDebug?: boolean;
  id: string;
  prompt: string;
  chatOnly?: boolean;
  target: string;
  model: string;
  version: number;
  attempt?: string;
  override?: string;
  reasoningEffort?: string | null;
  expectedBase?: string;
  branchName?: string;
};

export type TaskRequest = Submission & { requestId: string };

// A lost reply may outlive the run. Replay the original route and preconditions
// so that a queued prompt can never silently become a second, independent turn.
export function prepareTask(
  previous: TaskRequest | undefined,
  input: Submission,
  newId: () => string,
): TaskRequest {
  if (
    previous?.id === input.id &&
    previous.target === input.target &&
    previous.chatOnly === input.chatOnly &&
    previous.githubHead === input.githubHead &&
    previous.branchName === input.branchName &&
    previous.baseBranch === input.baseBranch &&
    previous.accessMode === input.accessMode &&
    JSON.stringify(previous.additionalTargetIds) === JSON.stringify(input.additionalTargetIds) &&
    previous.prompt === input.prompt &&
    previous.delegation === input.delegation &&
    previous.agentEdits === input.agentEdits &&
    previous.agentWorkspace === input.agentWorkspace &&
    previous.attachmentIds?.join(',') === input.attachmentIds?.join(',') &&
    previous.model === input.model &&
    previous.reasoningEffort === input.reasoningEffort &&
    previous.permissions?.debug === input.permissions?.debug &&
    previous.permissions?.autoApprove === input.permissions?.autoApprove &&
    !!previous.allowDebug === !!input.allowDebug
  )
    return previous;
  return { ...input, requestId: newId() };
}

function requestSettings(task: TaskRequest) {
  return {
    ...(task.reasoningEffort === undefined ? {} : { reasoningEffort: task.reasoningEffort }),
    ...(task.attachmentIds?.length ? { attachmentIds: task.attachmentIds } : {}),
  };
}

function creationSettings(task: TaskRequest) {
  return {
    ...(task.delegation ? { delegation: task.delegation } : {}),
    ...(task.delegation && task.agentEdits ? { agentEdits: true, agentWorkspace: task.agentWorkspace } : {}),
    ...(task.accessMode ? { accessMode: task.accessMode } : {}),
    ...(task.baseBranch ? { baseBranch: task.baseBranch } : {}),
    ...(task.additionalTargetIds ? { additionalTargetIds: task.additionalTargetIds } : {}),
    ...(task.branchName ? { branchName: task.branchName } : {}),
  };
}

function interactiveSettings(task: TaskRequest) {
  return {
    ...(task.permissions ? { permissions: task.permissions } : {}),
    ...(task.allowDebug ? { allowDebug: true } : {}),
  };
}

export function submitTask(api: Pick<CodeClient, 'create' | 'turn' | 'queue'>, task: TaskRequest) {
  const settings = requestSettings(task);
  const { id, requestId, version, prompt, attempt, override, expectedBase, target, model } = task;
  if (task.chatOnly) {
    const message = { requestId, prompt, reasoningEffort: task.reasoningEffort };
    if (!id) return api.create({ ...message, model, chatOnly: true });
    const attachment = target === '@chat' ? {} : { ...creationSettings(task), targetId: target, expectedBase };
    return api.turn(id, { ...message, version, model: override, ...attachment });
  }
  if (!id)
    return api.create({
      ...creationSettings(task),
      ...interactiveSettings(task),
      requestId,
      targetId: target,
      expectedBase,
      model: model || undefined,
      ...settings,
      prompt,
    });
  const turn = { version, requestId, prompt, model: override, ...settings };
  return attempt
    ? api.queue(id, { ...turn, attempt })
    : api.turn(id, {
        ...turn,
        ...(task.githubHead ? { githubHead: task.githubHead } : {}),
        ...interactiveSettings(task),
      });
}

export type EditBuffer = { file: { path: string; content: string; revision: string }; value: string };

export function modified(b: EditBuffer) {
  return b.file.content !== b.value || b.file.revision === 'new';
}

interface WorkDraft {
  scope?: string;
  sessionId: string;
  target: string;
  model: string;
  reasoningEffort?: string | null;
  prompt: string;
  files: EditBuffer[];
  attachments?: DraftAttachment[];
  delegation?: NonNullable<Submission['delegation']>;
  agentEdits?: boolean;
  agentWorkspace?: 'shared' | 'isolated';
  branchName?: string;
  taskRequest?: TaskRequest;
}

// One tab, one interrupted workspace. No persistent storage, commands or approval state.
export class InterruptedDraft {
  private saved?: WorkDraft;

  keep(input: WorkDraft) {
    this.clear();
    if (!input.scope || !input.target) return;
    const files = input.sessionId ? input.files.filter(modified) : [];
    if (input.prompt || files.length || input.attachments?.length || input.sessionId) this.saved = { ...input, files };
  }
  get hasEdits() {
    return !!(this.saved?.prompt || this.saved?.files.length || this.saved?.attachments?.length);
  }
  get pending() {
    return !!this.saved;
  }

  clear() {
    this.saved = undefined;
  }

  async recover(
    scope: string | undefined,
    targets: readonly string[],
    read: (id: string) => Promise<{ targetId?: string } | undefined>,
    signal: AbortSignal,
  ) {
    const saved = this.saved;
    if (!saved || signal.aborted) return;
    if (!scope || saved.scope !== scope || !targets.includes(saved.target)) {
      this.clear();
      return;
    }
    const session = saved.sessionId ? await read(saved.sessionId) : undefined;
    if (signal.aborted || this.saved !== saved) return;
    this.clear();
    if (saved.sessionId && session?.targetId !== saved.target) return;
    return saved;
  }
}
