import type { RunWorkReader } from '../../../core/application/services/runs/RunWorkReader.js';
import type { Knex } from 'knex';
import type { ContextScope } from '../../../core/domain/models/projects/ContextScope.js';
import type { InsightService } from '../../proactive-intelligence/application/InsightService.js';

interface Conversation {
  id: string;
  projectId: string | null;
  assistantId: string | null;
}

// Never reuse this cache across sources or requests. A project or assistant
// can become unavailable between two feed reads, even for the same account.
export class ActivityAccess {
  private readonly checked = new Map<string, Promise<boolean>>();
  private readonly chats = new Map<string, Conversation>();

  constructor(
    private readonly db: Knex,
    private readonly owner: string,
    private readonly insights: Pick<InsightService, 'validScope'>,
    private readonly privateChats?: Pick<RunWorkReader, 'privateChats'>,
  ) {}

  async load(ids: (string | null | undefined)[]) {
    this.chats.clear();
    this.checked.clear();
    const unique = new Set(ids.filter((id): id is string => !!id));
    if (!unique.size) return;
    const records: Conversation[] = this.privateChats
      ? await this.privateChats.privateChats(this.owner, [...unique])
      : await this.db('conversations')
          .where({ userId: this.owner, fresh: false, purpose: 'chat' })
          .whereIn('id', [...unique])
          .select('id', 'projectId', 'assistantId');
    for (const chat of records) this.chats.set(chat.id, chat);
  }

  async destination(chatId?: string | null, recorded?: ContextScope, expectedProject?: string | null) {
    const chat = chatId ? this.chats.get(chatId) : undefined;
    if (chatId && !chat) return;
    if (
      recorded &&
      (recorded.version !== 1 || recorded.fresh || !['default', 'project-only'].includes(recorded.mode))
    )
      return;
    const projectId = chat ? chat.projectId : (recorded?.projectId ?? expectedProject ?? null);
    if (expectedProject !== undefined && expectedProject !== projectId) return;
    if (recorded && recorded.projectId !== projectId) return;
    const assistantId = chat?.assistantId ?? null;
    const scope = { projectId, assistantId };
    const key = JSON.stringify(scope);
    const authorized = this.checked.get(key) ?? this.insights.validScope(this.owner, scope);
    this.checked.set(key, authorized);
    if (!(await authorized)) return;
    return {
      projectId: projectId ?? undefined,
      assistantId: assistantId ?? undefined,
      ...(this.privateChats && chat ? { conversationId: chat.id } : {}),
    };
  }
}
