import { sameContextScope } from '../../../core/domain/models/projects/ContextScope.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  emptyDefinition,
  WorkflowError,
  type WorkflowDefinition,
  type WorkflowDiagnostic,
  type WorkflowResourceBindings,
  type Workflow,
  type WorkflowExecution,
  type WorkflowContextScope,
} from '../domain/Workflow.js';
import type { WorkflowPageQuery, ExecutionPageQuery } from '../domain/WorkflowPaging.js';
import type { BindingCheckpoint, WorkflowAdmission, WorkflowRepository } from '../domain/WorkflowRepository.js';
import { canonicalJson, matchesSchema } from '../domain/WorkflowInterpreter.js';
import { bindWorkflowDraft, resolveWorkflowNode } from '../domain/WorkflowResourceBindings.js';
import { withinBudget, validateWorkflow, workflowDraftSchema } from '../domain/WorkflowValidation.js';
import { validateVersionReferences } from './WorkflowVersionReferences.js';
import type { WorkflowEffects } from './WorkflowEffects.js';

export interface WorkflowProfiles {
  defaultProfile: string;
  profiles: Record<string, 'native' | 'temporal'>;
  deploymentIds?: Record<string, string>;
  draining?: string[];
}
export interface WorkflowStart {
  rerunOfExecutionId?: string;
  sourceContextScope?: WorkflowContextScope;
  /** Server-issued evidence. It does not participate in deduplication. */
  watcherCheckId?: string;
  binding?: Omit<import('../domain/Workflow.js').WorkflowBindingOrigin, 'watcherCheckId'>;
  version?: number;
  input?: unknown;
  runtimeProfile?: string;
  conversationId?: string;
}
const invalid = (m: string) => new WorkflowError(422, 'invalid_workflow', m);
const notFound = () => new WorkflowError(404, 'workflow_not_found', 'Workflow resource not found');
function key(k: string) {
  if (typeof k !== 'string' || !k.trim() || k.length > 200)
    throw new WorkflowError(400, 'workflow_key_required', 'Provide a valid idempotency key');
  return k;
}
function name(n: string) {
  if (typeof n !== 'string' || !n.trim() || n.trim().length > 160)
    throw invalid('Workflow name must be 1 to 160 characters');
  return n.trim();
}
export function parseWorkflowDraft(value: unknown): WorkflowDefinition {
  if (!withinBudget(value)) throw invalid('Draft exceeds JSON limits');
  const draft = workflowDraftSchema.safeParse(value);
  if (!draft.success) throw invalid('Invalid draft structure or unsupported schema version');
  return draft.data as WorkflowDefinition;
}
export class WorkflowService {
  constructor(
    private readonly repo: WorkflowRepository,
    private readonly effects: WorkflowEffects,
    private readonly config: WorkflowProfiles = { defaultProfile: 'native', profiles: { native: 'native' } },
    private readonly wake?: (executionId: string) => void,
  ) {}

  private async afterCommit<T>(id: string, operation: Promise<T>): Promise<T> {
    const result = await operation;
    try {
      this.wake?.(id);
    } catch {
      /* SQL recovery will discover the durable intent. */
    }
    return result;
  }

  private async scope(owner: string, projectId?: string, conversationId?: string): Promise<WorkflowContextScope> {
    if (this.effects.captureScope) return this.effects.captureScope(owner, projectId, conversationId);
    if (projectId || conversationId)
      throw new WorkflowError(403, 'workflow_scope_unavailable', 'Cannot verify this resource scope');
    return { version: 1, projectId: null, mode: 'default' };
  }

  async create(
    owner: string,
    input: { name: string; draft?: unknown; resourceBindings?: WorkflowResourceBindings; projectId?: string | null },
    reservedId?: string,
  ): Promise<Workflow> {
    await this.scope(owner, input.projectId ?? undefined);
    const now = new Date().toISOString();
    const workflow = {
      id: reservedId ?? randomUUID(),
      userId: owner,
      name: name(input.name),
      projectId: input.projectId ?? null,
      ...bindWorkflowDraft(parseWorkflowDraft(input.draft ?? emptyDefinition()), input.resourceBindings),
      revision: 1,
      publishedVersion: null,
      status: 'active' as const,
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.insert(workflow);
    return workflow;
  }

  async get(owner: string, id: string) {
    const w = await this.repo.get(owner, id);
    if (!w) throw notFound();
    await this.scope(owner, w.projectId ?? undefined);
    return w;
  }

  private async authorized<T extends { projectId: string | null }>(owner: string, rows: T[]) {
    const result: T[] = [];
    for (const row of rows) {
      if (!row.projectId) {
        result.push(row);
        continue;
      }
      try {
        await this.scope(owner, row.projectId);
        result.push(row);
      } catch (e) {
        const error = e as { status?: number; statusCode?: number };
        if (![403, 404].includes(error?.statusCode ?? error?.status ?? 0)) throw e;
      }
    }
    return result;
  }

  async listPage(owner: string, options: WorkflowPageQuery = {}) {
    const page = await this.repo.listPage(owner, options);
    return { ...page, items: await this.authorized(owner, page.items) };
  }

  async executionPage(owner: string, options: ExecutionPageQuery = {}) {
    if (options.workflowId) await this.get(owner, options.workflowId);
    const page = await this.repo.executionPage(owner, options);
    return { ...page, items: await this.authorized(owner, page.items) };
  }

  async list(owner: string) {
    return this.authorized(owner, await this.repo.list(owner));
  }

  async update(owner: string, id: string, revision: number, input: { name?: string; status?: 'archived' }, publishedVersion?: number) {
    await this.get(owner, id);
    if (input.status !== undefined && input.status !== 'archived') throw invalid('Unsupported lifecycle change');
    return this.repo.edit(owner, id, revision, {
      ...(input.name !== undefined ? { name: name(input.name) } : {}),
      ...(input.status ? { status: input.status } : {}),
    }, publishedVersion);
  }

  async saveDraft(owner: string, id: string, revision: number, value: unknown, bindings?: WorkflowResourceBindings) {
    const workflow = await this.get(owner, id);
    return this.repo.edit(
      owner,
      id,
      revision,
      bindWorkflowDraft(parseWorkflowDraft(value), bindings ?? workflow.resourceBindings),
    );
  }

  validate(candidate: unknown) {
    return validateWorkflow(candidate);
  }

  async validateDraft(owner: string, id: string, candidate: unknown, bindings?: WorkflowResourceBindings) {
    const workflow = await this.get(owner, id);
    return this.publicationChecks(workflow, candidate, bindings ?? workflow.resourceBindings);
  }

  async validateCandidate(
    owner: string,
    projectId: string | null,
    candidate: unknown,
    bindings?: WorkflowResourceBindings,
  ) {
    await this.scope(owner, projectId ?? undefined);
    return this.publicationChecks({ userId: owner, projectId, id: 'unpublished' }, candidate, bindings);
  }

  private async publicationChecks(
    workflow: Pick<Workflow, 'userId' | 'id' | 'projectId'>,
    candidate: unknown,
    bindings?: WorkflowResourceBindings,
  ) {
    const result = this.validate(candidate);
    if (!result.valid) return result;
    const definition = candidate as WorkflowDefinition;
    const diagnostics: WorkflowDiagnostic[] = [];
    const check = async (path: string, work: () => Promise<void>, nodeId?: string) => {
      try {
        await work();
      } catch (error) {
        const failure = error as Error & { status?: number; statusCode?: number };
        const status = failure.status ?? failure.statusCode;
        if (!status || status >= 500) throw error;
        diagnostics.push({ path, nodeId, message: failure.message });
      }
    };
    await check('nodes', () =>
      validateVersionReferences(this.repo, workflow.userId, workflow.id, workflow.projectId, definition),
    );
    for (const [index, node] of definition.nodes.entries()) {
      await check(
        'nodes.' + index,
        async () => {
          const resolved = resolveWorkflowNode(node, bindings);
          await this.effects.validateNode?.(workflow.userId, workflow.projectId, resolved);
        },
        node.id,
      );
    }
    return { valid: diagnostics.length === 0, diagnostics };
  }

  async publish(owner: string, id: string, revision: number, operationKey: string) {
    const workflow = await this.get(owner, id);
    key(operationKey);
    if (workflow.revision === revision) {
      const result = await this.publicationChecks(workflow, workflow.draft, workflow.resourceBindings);
      if (!result.valid)
        throw new WorkflowError(422, 'invalid_workflow', result.diagnostics[0].message, {
          diagnostics: result.diagnostics,
        });
    }
    return this.repo.publish(owner, id, revision, operationKey);
  }

  async versions(owner: string, id: string) {
    await this.get(owner, id);
    return this.repo.versions(owner, id);
  }

  async version(owner: string, id: string, v: number) {
    await this.get(owner, id);
    const result = await this.repo.version(owner, id, v);
    if (!result) throw notFound();
    return result;
  }

  private runtimeProfile(requested?: string) {
    const name = requested ?? this.config.defaultProfile;
    if (this.config.draining?.includes(name))
      throw new WorkflowError(503, 'workflow_profile_draining', 'The workflow runtime is draining');
    if (!Object.hasOwn(this.config.profiles, name)) throw invalid('Workflow runtime profile is unavailable');
    return {
      runtimeProfile: name,
      runtimeKind: this.config.profiles[name],
      runtimeDeploymentId: this.config.deploymentIds?.[name] ?? null,
    };
  }

  private requireSourceScope(expected: WorkflowContextScope | undefined, actual: WorkflowContextScope) {
    if (expected && !sameContextScope(expected, actual))
      throw new WorkflowError(
        403,
        'workflow_source_scope',
        'The admitted evidence belongs to a different project or memory mode',
      );
  }

  /** Read-only reconciliation for a dispatch whose response was lost. Never admits a new run. */
  async receipt(owner: string, id: string, version: number, operationKey: string) {
    await this.get(owner, id);
    const hash = createHash('sha256').update(canonicalJson({ version, input: {} })).digest('hex');
    return this.repo.admission(owner, id, key(operationKey), hash);
  }

  async start(owner: string, id: string, request: WorkflowStart, operationKey: string) {
    const { run, key, hash } = await this.prepareStart(owner, id, request, operationKey);
    const admitted = await this.repo.admit(run, key, hash);
    return this.afterCommit(admitted.id, Promise.resolve(admitted));
  }

  async startBindingBatch(checkpoint: BindingCheckpoint, requests: { request: WorkflowStart; key: string }[]) {
    const admissions: WorkflowAdmission[] = [];
    for (const { request, key } of requests) {
      admissions.push(await this.prepareStart(checkpoint.userId, checkpoint.workflowId, request, key));
    }
    const admitted = await this.repo.admitBatch(checkpoint, admissions);
    for (const run of admitted) await this.afterCommit(run.id, Promise.resolve(run));
  }

  private async prepareStart(
    owner: string,
    id: string,
    request: WorkflowStart,
    operationKey: string,
  ): Promise<WorkflowAdmission> {
    key(operationKey);
    if (!withinBudget(request)) throw invalid('Workflow input exceeds JSON bounds');
    const { sourceContextScope, watcherCheckId, ...admission } = request;
    const hash = createHash('sha256').update(canonicalJson(admission)).digest('hex');
    const workflow = await this.get(owner, id);
    const prior = await this.repo.admission(owner, id, operationKey, hash);
    if (prior) {
      this.requireSourceScope(sourceContextScope, prior.contextScope);
      return { run: prior, key: operationKey, hash };
    }
    const version = request.version ?? workflow.publishedVersion;
    if (!version) throw invalid('Publish the workflow before starting an execution');
    const v = await this.repo.version(owner, id, version);
    if (!v) throw notFound();
    const profile = this.runtimeProfile(request.runtimeProfile);
    const input = request.input === undefined ? {} : request.input;
    if (!matchesSchema(v.definition.inputSchema, input)) throw invalid('Input does not match the published schema');
    const contextScope = await this.scope(owner, workflow.projectId ?? undefined, request.conversationId);
    this.requireSourceScope(sourceContextScope, contextScope);
    if (contextScope.projectId !== workflow.projectId)
      throw new WorkflowError(403, 'workflow_scope_mismatch', 'Conversation does not belong to this workflow scope');
    const now = new Date();
    const run: WorkflowExecution = {
      id: randomUUID(),
      workflowId: id,
      ...(request.rerunOfExecutionId ? { rerunOfExecutionId: request.rerunOfExecutionId } : {}),
      ...(request.binding ? { binding: { ...request.binding, watcherCheckId } } : {}),
      userId: owner,
      projectId: workflow.projectId,
      conversationId: request.conversationId ?? null,
      version,
      ...profile,
      interpreterVersion: 1,
      input,
      output: null,
      status: 'pending',
      reason: null,
      currentNodeId: v.definition.entry,
      cancelRequested: false,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      deadline: new Date(now.getTime() + 365 * 86400000).toISOString(),
      sequence: 0,
      contextScope,
    };
    return { run, key: operationKey, hash };
  }

  async rerun(owner: string, executionId: string, operationKey: string) {
    const prior = await this.execution(owner, executionId);
    const replay = await this.repo.rerunReceipt(owner, prior.workflowId, executionId, key(operationKey));
    if (replay) return replay;
    if (!['completed', 'failed', 'cancelled', 'needs_attention'].includes(prior.status) || prior.historyPrunedAt)
      throw new WorkflowError(
        409,
        'workflow_rerun_unavailable',
        'Rerun requires a closed or held execution with retained input',
      );
    const runtime = this.runtimeProfile(prior.runtimeProfile);
    if (runtime.runtimeDeploymentId !== prior.runtimeDeploymentId)
      throw new WorkflowError(
        409,
        'workflow_rerun_deployment_changed',
        'The original workflow deployment is unavailable',
      );
    return this.start(
      owner,
      prior.workflowId,
      {
        input: prior.input,
        runtimeProfile: prior.runtimeProfile,
        version: prior.version,
        ...(prior.conversationId ? { conversationId: prior.conversationId } : {}),
        sourceContextScope: prior.contextScope,
        rerunOfExecutionId: executionId,
      },
      operationKey,
    );
  }

  async executions(owner: string, id?: string) {
    if (id) await this.get(owner, id);
    return this.authorized(owner, await this.repo.executions(owner, id));
  }

  async execution(owner: string, id: string) {
    const e = await this.repo.execution(owner, id);
    if (!e) throw notFound();
    await this.scope(owner, e.projectId ?? undefined);
    return e;
  }

  async steps(owner: string, id: string) {
    await this.execution(owner, id);
    return this.repo.steps(owner, id);
  }

  async events(owner: string, id: string, after = 0, limit = 100) {
    const run = await this.execution(owner, id);
    if (after > 0 && after < (run.firstAvailableSequence ?? 1) - 1)
      throw new WorkflowError(410, 'workflow_cursor_expired', 'Execution history has been compacted', {
        executionId: id,
        firstAvailableSequence: run.firstAvailableSequence,
      });
    return this.repo.events(owner, id, Math.max(0, after), Math.min(250, Math.max(1, limit)));
  }

  async cancel(owner: string, id: string, k: string) {
    await this.execution(owner, id);
    return this.afterCommit(id, this.repo.command(owner, id, key(k), 'cancel', {}));
  }

  async signal(owner: string, id: string, req: { stepId: string; decision: 'approve' | 'reject' }, k: string) {
    await this.execution(owner, id);
    if (!req.stepId || !['approve', 'reject'].includes(req.decision)) throw invalid('Invalid decision');
    return this.afterCommit(
      id,
      this.repo.command(owner, id, key(k), 'signal', { stepId: req.stepId, decision: req.decision, actor: owner }),
    );
  }

  async resolve(
    owner: string,
    id: string,
    req: {
      stepId: string;
      outcome: 'completed' | 'failed' | 'repeat';
      evidence: string;
      output?: unknown;
      acknowledgeDuplicateRisk?: boolean;
    },
    k: string,
  ) {
    await this.execution(owner, id);
    if (
      !req.stepId ||
      !['completed', 'failed', 'repeat'].includes(req.outcome) ||
      !req.evidence?.trim() ||
      !withinBudget(req)
    )
      throw invalid('Provide a verified resolution and evidence');
    if (req.outcome === 'repeat' && req.acknowledgeDuplicateRisk !== true)
      throw invalid('Acknowledge the duplicate-effect risk to repeat this occurrence');
    return this.afterCommit(id, this.repo.command(owner, id, key(k), 'resolve', { ...req, actor: owner }));
  }
}
