import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { Subagent } from '../../../domain/models/subagents/Subagent.js';
import type { ContentItem, Message } from '../../../domain/models/messages/Message.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import type { SubagentRepository } from '../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { MessageRepository } from '../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { RunRecoveryProjectionRepository } from '../../../domain/ports/repositories/runs/RunRecoveryProjectionRepository.js';
import { AppError } from '../../../../shared/types/errorTypes.js';

export interface SubagentActivityOptions {
  limit?: number;
  beforeSequence?: number;
}

export interface SubagentVisibleContent {
  type: string;
  text?: string;
  functionName?: string;
  status?: string;
  toolInvocationId?: string;
  mediaId?: string;
}

export interface SubagentActivity {
  messages: Array<{
    id?: string;
    sequence?: number;
    role: string;
    at: Date;
    content: SubagentVisibleContent[];
  }>;
  liveRun?: { runId: string; status: Run['status']; statusDetail?: Run['statusDetail']; content: SubagentVisibleContent[] };
  latestUpdate?: { runId?: string; text: string; at: Date };
  nextCursor?: number;
  truncated: boolean;
  conversationRef: string;
  runHistoryRef: string;
}

interface TextBudget { remaining: number; truncated: boolean }

/** Bounded owner-authorized visible activity; never replays an entire Run event log. */
@injectable()
export class SubagentActivityReader {
  constructor(
    @inject(CoreTypes.SubagentRepository) private readonly workers: SubagentRepository,
    @inject(CoreTypes.RunRepository) private readonly runs: RunRepository,
    @inject(CoreTypes.MessageRepository) private readonly messages: MessageRepository,
    @inject(CoreTypes.RunRecoveryProjectionRepository) private readonly projections: RunRecoveryProjectionRepository,
  ) {}

  async read(worker: Subagent, options: SubagentActivityOptions = {}): Promise<SubagentActivity> {
    const canonical = await this.workers.get(worker.userId, worker.id);
    if (canonical?.conversationId !== worker.conversationId) throw this.notFound();
    const requested = Number.isSafeInteger(options.limit) ? options.limit! : 16;
    const limit = Math.max(1, Math.min(32, requested));
    const runId = await this.currentOrLatestRunId(canonical);
    const [page, assistants, run] = await Promise.all([
      this.messages.getMessages(canonical.conversationId, { limit: limit + 1, beforeSequence: options.beforeSequence, includeIntermediate: true }),
      this.messages.getMessages(canonical.conversationId, { limit: 1, role: 'assistant', includeIntermediate: true }),
      runId ? this.runs.getById(runId) : undefined,
    ]);
    this.assertRunOwned(canonical, run);
    const projection = run ? await this.projections.getByRunId(run.id) : null;
    if (projection && projection.conversationId !== canonical.conversationId) throw this.notFound();
    const budget: TextBudget = { remaining: 12_288, truncated: page.length > limit };
    const liveContent = visibleContent(projection?.partialContentItems ?? [], budget);
    const selected = page.slice(-limit);
    const rendered = selected.filter(message => this.isVisibleMessage(message, canonical))
      .map(message => ({ id: message.id, sequence: message.sequence, role: message.role, at: message.timestamp ?? canonical.updatedAt,
        content: visibleContent(message.content, budget) }));
    const assistant = assistants.find(message => message.role === 'assistant' && message.conversationId === canonical.conversationId);
    const livePreview = run?.status === 'running' || run?.status === 'queued'
      ? latestVisibleText(projection?.partialContentItems ?? []) : '';
    const preview = livePreview || latestVisibleText(assistant?.content ?? []);
    return {
      messages: rendered,
      liveRun: run ? { runId: run.id, status: run.status, statusDetail: run.statusDetail, content: liveContent } : undefined,
      latestUpdate: preview ? { runId: run?.id, text: preview.slice(0, 240), at: (livePreview ? projection?.updatedAt : assistant?.timestamp) ?? canonical.updatedAt } : undefined,
      nextCursor: page.length > limit ? selected[0]?.sequence : undefined,
      truncated: budget.truncated,
      conversationRef: `/conversations/${canonical.conversationId}/messages`,
      runHistoryRef: `/subagents/${canonical.id}/runs`,
    };
  }

  private async currentOrLatestRunId(worker: Subagent): Promise<string | undefined> {
    if (worker.currentRunId) return worker.currentRunId;

    const pending = await this.workers.listAdmissionPage({ userId: worker.userId, subagentId: worker.id, pendingOnly: true, limit: 1 });

    return pending.items[0]?.runId ?? worker.latestRunId;
  }

  private assertRunOwned(worker: Subagent, run: Run | null | undefined): void {
    if (run && (run.userId !== worker.userId || run.subagentId !== worker.id || run.conversationId !== worker.conversationId))
      throw this.notFound();
  }

  private isVisibleMessage(message: Message, worker: Subagent): boolean {
    return message.conversationId === worker.conversationId && (message.role === 'user' || message.role === 'assistant');
  }

  private notFound(): AppError {
    return new AppError(404, 'Subagent activity not found.', { code: 'subagent_not_found' });
  }
}

function visibleContent(content: readonly ContentItem[], budget: TextBudget): SubagentVisibleContent[] {
  const visible = content.filter(item => item.type !== 'reasoning_text');
  if (visible.length > 4) budget.truncated = true;
  return visible.slice(-4).flatMap(item => projectVisibleItem(item, budget));
}

function projectVisibleItem(item: ContentItem, budget: TextBudget): SubagentVisibleContent[] {
  if (item.type === 'text' || item.type === 'intermediate_text') {
    const maximum = Math.min(4096, budget.remaining);
    const text = maximum > 0 ? item.text.slice(-maximum) : '';
    budget.remaining -= text.length;
    if (text.length < item.text.length) budget.truncated = true;
    return [{ type: item.type, text }];
  }
  if (item.type === 'tool_invocation') return [{ type: item.type, functionName: item.functionName.slice(0, 128),
    status: item.status, toolInvocationId: item.toolInvocationId.slice(0, 128) }];
  if ('mediaId' in item) return [{ type: item.type, mediaId: item.mediaId.slice(0, 128) }];
  return [];
}

function latestVisibleText(content: readonly ContentItem[]): string {
  for (const item of [...content].reverse()) {
    if (item.type !== 'text' && item.type !== 'intermediate_text') continue;
    const text = item.text.replace(/\s+/g, ' ').trim();
    if (text) return text.length > 240 ? `${text.slice(0, 237)}...` : text;
  }
  const tool = [...content].reverse().find(item => item.type === 'tool_invocation');
  return tool ? `${tool.functionName.slice(0, 128)}: ${tool.status}` : '';
}
