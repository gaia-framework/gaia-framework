import type { Container } from 'inversify';
import type { Knex } from 'knex';
import type { ConversationAppService } from '../../../../core/application/services/conversations/ConversationAppService.js';
import type { RunAppService } from '../../../../core/application/services/runs/RunAppService.js';
import type { ToolExecutionContext } from '../../../../core/domain/models/tools/ToolExecutionContext.js';
import type { ToolRegistry } from '../../../../core/infrastructure/ai/tools/registry/ToolRegistry.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import {
  applyName,
  automationPlan,
  isLinked,
  linkedChoices,
  readName,
  targetFunction,
  type LinkedAction,
} from '../../application/initiative/LinkedPlan.js';
import type { Authority } from '../../application/initiative/ChecklistPolicy.js';
import type { Account, Preview, Repository } from '../../application/Ports.js';
import { digest } from '../../application/Selection.js';
import { localTime } from '../../domain/Timing.js';
import type { Candidate } from '../../domain/Insight.js';
import { stale, type Receipt } from './KnexChecklistStore.js';
import { confirmedCreation, creationFingerprint } from './CreationProof.js';
import { assertUpcoming } from '../../application/initiative/ReminderSchedule.js';

const registration = {
  create_reminder: 'scheduledTasks',
  create_watcher: 'watchers',
  create_workflow_draft: 'workflows',
};

const instructions = [
  'Call apply_insight_automation exactly once, with the action and intentId supplied in this message.',
  'The owner must approve the exact automation. Do not supply alternate arguments or additional tools.',
  'Report only the returned result. Never claim a pending action was completed.',
].join(' ');

const receipts = 'insight_initiative_receipts';

interface DispatchReceipt {
  id: string;
  userId: string;
  itemId: string;
  status: string;
  at: number;
  action: string;
  effectFingerprint: string | null;
  runId: string | null;
  conversationId: string | null;
}

export class AutomationRun {
  constructor(
    private readonly container: Container,
    private readonly db: Knex,
    private readonly repository: Repository,
    private readonly clock: () => number,
  ) {}

  offered(owner: Account, c: Candidate, policy: Authority) {
    return linkedChoices(owner, c, policy).filter((action) => this.registered(action));
  }

  async canStart(userId: string, itemId: string, candidate: Candidate): Promise<boolean> {
    const pending: DispatchReceipt | undefined = await this.db(receipts)
      .where({ userId, itemId })
      .whereNotNull('dispatchHash')
      .whereIn('status', ['pending', 'review_requested', 'dispatching', 'uncertain', 'created'])
      .first();
    if (!pending) return true;
    if (pending.status === 'created') return false;
    if (pending.status !== 'review_requested') {
      await this.reconcile(pending, candidate);
      return false;
    }

    if (!pending.runId || !pending.conversationId) return false;
    const runs = this.container.get<RunAppService>(CoreTypes.RunAppService);
    const run = await runs.getRun(pending.runId, userId).catch(() => null);
    if (run?.id !== pending.runId || run.userId !== userId || run.conversationId !== pending.conversationId)
      return false;
    if (!['cancelled', 'failed', 'completed'].includes(run.status)) return false;
    // Only a successful claim can enter the native handler. A terminal Run that
    // never claimed cannot have created anything, including after rejection.
    const status = run.status === 'completed' ? 'not_created' : run.status;
    const changed = await this.db(receipts)
      .where({ userId, id: pending.id, status: 'review_requested' })
      .update({ status });
    return Boolean(changed);
  }

  private async reconcile(receipt: DispatchReceipt, candidate: Candidate) {
    const { id, userId, itemId, status, action, effectFingerprint } = receipt;
    if (status !== 'uncertain' && Number(receipt.at) + 300000 > this.clock()) return;
    const target = this.db(receipts).where({ id, userId, itemId, action, status });
    // A Run alone proves neither creation nor failure after dispatch. Positive proof
    // must come from the original memory reservation for exactly this payload.
    if (effectFingerprint && isLinked(action)) {
      const created = await confirmedCreation(this.container, userId, candidate, action, effectFingerprint);
      if (created) {
        await target.where({ effectFingerprint }).update({ status: 'created' });
        return;
      }
    }
    if (status !== 'uncertain') await target.update({ status: 'uncertain' });
  }

  private registered(action: LinkedAction) {
    const registry = this.container.get<ToolRegistry>(CoreTypes.ToolRegistry);
    const target = registry.findToolForFunction(targetFunction[action]);
    if (target?.id !== registration[action] || registry.findToolForFunction(applyName)?.id !== 'insights')
      return;
    if (action === 'create_watcher' && registry.findToolForFunction(readName)?.id !== 'insights') return;
    return target;
  }

  async available(userId: string, conversationId: string) {
    const registered = await this.db(receipts)
      .where({ userId, conversationId })
      // The native handler rechecks mandatory approval after our single-use dispatch claim.
      .whereIn('status', ['pending', 'review_requested', 'dispatching'])
      .whereNotNull('dispatchHash')
      .first('id');
    if (!registered) return false;
    const intent = await this.repository.intent(userId, registered.id);
    return !!intent && Number(intent.expires) > this.clock();
  }

  private async reserve(owner: Account, intent: Preview, policy: Authority) {
    const now = this.clock();
    const bucket = 'model:' + localTime(now, owner.settings.timeZone).date;
    return this.repository.reserve(
      owner.userId,
      owner.revision,
      ['automation:proposal:' + intent.id, 'automation:result:' + intent.id],
      bucket,
      policy.modelLimit,
      now,
      60000,
    );
  }

  async start(
    owner: Account,
    c: Candidate,
    intent: Preview,
    policy: Authority,
    validate: () => Promise<void>,
  ): Promise<Receipt> {
    if (!(await this.reserve(owner, intent, policy)))
      return { status: 'limited', summary: 'This action requires two model requests. No Run started.' };
    await validate();
    const { userId } = owner;
    const { model } = policy;
    const chat = await this.newChat(userId, model, c.projectId);
    await validate();
    const runs = this.container.get<RunAppService>(CoreTypes.RunAppService);
    const tools = [{ name: applyName }];
    if (intent.action === 'create_watcher') tools.push({ name: readName });
    const registered = await this.db(receipts)
      .where({ id: intent.id, userId, status: 'pending' })
      .update({ conversationId: chat.id });
    if (!registered) throw stale();
    const result = await runs.createRun({
      userId,
      model,
      conversationId: chat.id,
      instructions,
      tools,
      workspaceIds: [],
      content: [{ type: 'text', text: JSON.stringify({ intentId: intent.id, action: intent.action }) }],
      settings: { maxTokens: 600 },
      execution: {
        maxDurationMs: 240000,
        maxToolCallRounds: 1,
        budget: { maxRequests: 2, maxAdmissions: 0 },
      },
    });
    if (!result.runId || result.conversationId !== chat.id) throw stale();
    return {
      status: 'review_requested',
      runId: result.runId,
      conversationId: result.conversationId,
      summary:
        'Open the new chat to review the exact automation. The resource is created only after Run approval.',
    };
  }

  private async newChat(userId: string, model: string, projectId: string | null) {
    const chats = this.container.get<ConversationAppService>(CoreTypes.ConversationAppService);
    const chat = await chats.createConversation({
      userId,
      model,
      fresh: false,
      // These actions originate from GAIA. Omitting this field would inherit a project's default assistant.
      assistantId: null,
      projectId,
      delegation: { enabled: false },
      title: 'Review automation from Insights',
    });
    if (
      !chat?.id ||
      chat.userId !== userId ||
      chat.fresh !== false ||
      chat.delegation?.enabled ||
      chat.assistantId ||
      (chat.projectId ?? null) !== projectId ||
      chat.model !== model
    )
      throw stale();
    return chat;
  }

  private async claim(
    owner: Account,
    intent: Preview,
    ctx: ToolExecutionContext,
    policy: Authority,
    payload: object,
    effectFingerprint: string,
  ) {
    const receipt = {
      id: intent.id,
      userId: owner.userId,
      itemId: intent.itemId,
      action: intent.action,
      runId: ctx.runId,
      conversationId: ctx.conversation!.id,
      dispatchHash: digest([policy.model, payload]),
      status: 'review_requested',
    };
    return await this.db.transaction(async (tx) => {
      const active = await tx('insight_accounts')
        .where({ userId: owner.userId, revision: owner.revision, enabled: true })
        .update({ revision: owner.revision });
      if (!active || owner.revision !== intent.epoch) throw stale();
      const now = this.clock();
      const current = await tx('insight_items')
        .where({ id: intent.itemId, userId: owner.userId, revision: intent.revision })
        .where('expires', '>', now)
        .update({ revision: intent.revision });
      assertUpcoming(intent.remindAt, now);
      if (!current || Number(intent.expires) <= now) throw stale();
      if (!(await tx(receipts).where(receipt).update({ status: 'dispatching', effectFingerprint })))
        throw stale();
    });
  }

  async dispatch(
    owner: Account,
    c: Candidate,
    intent: Preview,
    policy: Authority,
    ctx: ToolExecutionContext,
  ) {
    const { userId } = owner;
    if (
      !isLinked(intent.action) ||
      !ctx.runId ||
      !ctx.authorizeDispatch ||
      ctx.userId !== userId ||
      !ctx.conversation?.id
    )
      throw stale();
    const action = intent.action;
    const name = targetFunction[action];
    const target = this.registered(action);
    if (!target) throw stale();
    const registry = this.container.get<ToolRegistry>(CoreTypes.ToolRegistry);
    const available = await registry.resolveForUser(
      userId,
      [{ name }],
      ctx.conversation.id,
      ctx.contextScope,
    );
    if (!available.some((entry) => entry.name === name)) throw stale();
    const plan = automationPlan(c, intent, policy.model);
    const fingerprint = creationFingerprint(c.projectId, plan);
    await ctx.authorizeDispatch();
    await this.claim(owner, intent, ctx, policy, plan, fingerprint);
    const key = { id: intent.id, userId, status: 'dispatching' };
    try {
      ctx.abortSignal?.throwIfAborted();
      // Call the registered native handler, which reserves exactly one resource via MemoryActionService.
      await target.handle(name, plan, userId, ctx.conversation.id, ctx);
      const created = await confirmedCreation(this.container, userId, c, action, fingerprint);
      const status = created ? 'created' : 'uncertain';
      await this.db(receipts).where(key).update({ status });
      return { action, status };
    } catch (error) {
      await this.db(receipts).where(key).update({ status: 'uncertain' });
      throw error;
    }
  }
}
