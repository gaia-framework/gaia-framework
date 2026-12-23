import { topicReference } from '../../../../domain/services/conversation-recall/ConversationSearchGuidance.js';
import { readMessageTimes, recordedMessageTime } from '../../dao/knex/MessageTimes.js';
import { checkConversationChoice, readOriginalStatements, readConversationSources, recordConversationSources } from '../../dao/knex/ConversationSources.js';
import type { OriginalEvidence, OriginalEvidenceLookup, RecallObservation, RecallOrigin } from '../../../../domain/ports/repositories/conversations/ConversationRecallCanonicalRepository.js';
import { restrictToJournal } from '../identity/IdentityRecallCandidates.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../domain/models/projects/ContextScope.js';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import { applyContextScope } from '../../dao/knex/ContextScopeQuery.js';
import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import type {
  ConversationRecallEvidenceMessage,
  ConversationRecallHistoryMessage,
  ConversationRecallHistoryPage,
  ConversationRecallRecentConversation,
  ConversationRecallResult,
  ConversationRecallSourceSpan,
} from "../../../../domain/models/conversation-recall/ConversationRecall.js";
import type {
  ConversationRecapCitation,
  ConversationRecapSourceConversation,
  ConversationRecapSourceMessage,
  ConversationRecapSourcePage,
} from "../../../../domain/models/conversation-recall/ConversationRecap.js";
import { ConversationRecallValidationError } from "../../../../domain/models/conversation-recall/ConversationRecall.js";
import type { ConversationRecallCanonicalRepository } from "../../../../domain/ports/repositories/conversations/ConversationRecallCanonicalRepository.js";
import {
  containsSensitiveConversationRecallText,
  extractConversationRecallText,
  hashConversationRecallText,
  isWithinConversationRecallDateRange,
  renderConversationRecallSourceSpans,
  sanitizeConversationRecallTitle,
  splitConversationRecallTextSpans,
  type ConversationRecallTokenCounter,
} from "../../../../domain/services/conversation-recall/ConversationRecallPolicy.js";
import CoreTypes from "../../../di/types.js";

interface HistoryCursor {
  readonly contextScope?: ContextScope;
  readonly version: 1;
  readonly conversationId: string;
  readonly messageId: string;
  readonly sequence: number;
  readonly endOffset: number;
  readonly contentHash: string;
}

interface RecentCursorPayload {
  readonly contextScope?: ContextScope;
  readonly version?: 2 | 3;
  readonly activityAt: string;
  readonly id: string;
  readonly dateFrom?: string;
  readonly dateTo?: string;
}

interface CanonicalMessageRow {
  readonly id: string;
  readonly conversationId: string;
  readonly sequence: number;
  readonly role: string;
  readonly content: string | unknown;
  readonly timestamp: Date | string | number | null;
}

@injectable()
export class KnexConversationRecallCanonicalRepository implements ConversationRecallCanonicalRepository {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly knexClient: Knex,
    @inject(CoreTypes.ConversationRecallTokenCounter)
    private readonly tokens: ConversationRecallTokenCounter,
  ) {}

  checkChoice(origin: RecallOrigin, target: string, defaultEnabled: boolean) {
    return checkConversationChoice(this.knexClient, origin, target, defaultEnabled);
  }

  recordSources(origin: RecallOrigin, evidence: RecallObservation[]) {
    return recordConversationSources(this.knexClient, origin, evidence);
  }

  async getRecallTopic({ conversationId, userId, runId }: RecallOrigin) {
    const row = await this.knexClient('runs as r')
      .join('messages as m', 'm.id', 'r.triggerMessageId')
      .join('conversations as c', 'c.id', 'r.conversationId')
      .where({
        'r.id': runId, 'r.userId': userId, 'r.conversationId': conversationId, 'r.origin': 'interactive',
        'm.conversationId': conversationId, 'm.role': 'user', 'c.userId': userId, 'c.fresh': false, 'c.purpose': 'chat',
      })
      .whereNull('c.sourceServiceUserId').whereNull('r.subagentId').first('m.content');
    if (!row) return undefined;
    const text = this.extractRowText(row.content);
    return text.length <= 4096 && !containsSensitiveConversationRecallText(text) ? topicReference(text) : undefined;
  }

  async getOriginalEvidence(input: OriginalEvidenceLookup): Promise<OriginalEvidence> {
    const empty = { statements: [], recapIds: new Set<string>() };
    if (input.contextScope?.fresh || !input.replies.length) return empty;
    const { userId, defaultEnabled, contextScope } = input;
    const answers = input.replies.flatMap(item => item.answerIds).slice(0, 30);
    const prompts = input.replies.flatMap(item => item.promptIds ?? []).slice(0, 30);
    if (!answers.length && !prompts.length) return empty;

    // Resolve only assistant replies that actually appeared in this lookup.
    // The current Run and the intermediate chat must share an owner and identity.
    const linked = await this.linkedReplies(input, answers, prompts);
    const recapIds = new Set(linked.keys());
    const originals = new Map<string, ConversationRecallResult>();
    for (const { conversationId, answerIds } of input.replies.slice(0, 3)) {
      const eligible = answerIds.filter(id => linked.get(id) === conversationId);
      if (!eligible.length) continue;
      const rows = await readOriginalStatements(this.knexClient, { userId, defaultEnabled, conversationId, answers: eligible });
      for (const row of rows) {
        if (row.conversationId === input.conversationId || originals.has(row.conversationId)) continue;
        if (!Number.isFinite(row.createdAt.getTime()) || !isWithinConversationRecallDateRange(row.createdAt, input)) continue;
        const tokenCount = this.tokens.count(row.text);
        if (!row.text || tokenCount > 500) continue;
        const allowed = await this.authorizeConversation({ userId, defaultEnabled, contextScope, conversationId: row.conversationId });
        if (!allowed) continue;
        const { conversationId: source, title, ...message } = row;
        originals.set(source, {
          conversationId: source, title, startSequence: row.sequence, endSequence: row.sequence,
          startedAt: row.createdAt, endedAt: row.createdAt, tokenCount, messages: [{ ...message, role: 'user' }],
        });
        if (originals.size === 3) return { statements: [...originals.values()], recapIds };
      }
    }
    return { statements: [...originals.values()], recapIds };
  }

  private async linkedReplies(input: OriginalEvidenceLookup, answers: string[], prompts: string[]) {
    const { userId, conversationId, runId } = input;
    const query = this.knexClient('runs as r')
      .join('conversations as c', 'c.id', 'r.conversationId')
      .join('conversation_answer_sources as s', 's.runId', 'r.id')
      .join('runs as active', function join() { this.onVal('active.id', '=', runId); })
      .join('conversations as origin', 'origin.id', 'active.conversationId')
      .join('conversation_participants as cp', 'cp.conversationId', 'origin.id')
      .where({ 'r.userId': userId, 'r.status': 'completed', 'r.origin': 'interactive',
        'c.userId': userId, 'c.fresh': false, 'c.purpose': 'chat', 'origin.id': conversationId,
        'origin.userId': userId, 'origin.fresh': false, 'origin.purpose': 'chat', 'active.userId': userId,
        'active.origin': 'interactive', 'cp.userId': userId, 'cp.participantType': 'user' })
      .whereNull('origin.sourceServiceUserId').whereNull('active.subagentId')
      .whereNot('c.id', conversationId)
      .where(lookup => lookup.whereIn('r.resultMessageId', answers).orWhereIn('r.triggerMessageId', prompts))
      .where(builder => builder.whereRaw('?? = ??', ['c.assistantId', 'origin.assistantId'])
        .orWhere(match => match.whereNull('c.assistantId').whereNull('origin.assistantId')))
      .distinct('r.resultMessageId', 'r.triggerMessageId', 'r.conversationId');
    applyContextScope(query, 'c.projectId', userId, input.contextScope ?? PERSONAL_CONTEXT_SCOPE);
    applyContextScope(query, 'origin.projectId', userId, input.contextScope ?? PERSONAL_CONTEXT_SCOPE);
    const rows = await query;
    const linked = new Map<string, string>();
    for (const row of rows) {
      if (answers.includes(row.resultMessageId)) linked.set(row.resultMessageId, row.conversationId);
      if (prompts.includes(row.triggerMessageId)) linked.set(row.triggerMessageId, row.conversationId);
    }
    return linked;
  }

  async getRunSources(origin: RecallOrigin, defaultEnabled: boolean) {
    const sources = await readConversationSources(this.knexClient, { ...origin, defaultEnabled });
    return sources.get(origin.runId);
  }

  async hydrateCandidate(input: Parameters<ConversationRecallCanonicalRepository["hydrateCandidate"]>[0]): Promise<ConversationRecallResult | null> {
    const chunk = await this.knexClient("conversation_recall_chunks as c")
      .join("conversation_recall_index_state as s", "s.conversationId", "c.conversationId")
      .join("conversation_recall_revision_chunks as r", function activeMembership() {
        this.on("r.conversationId", "=", "s.conversationId")
          .andOn("r.chunkId", "=", "c.id")
          .andOn(function currentRevision() {
            this.on("r.revision", "=", "s.activeLexicalRevision").orOn("r.revision", "=", "s.activeSemanticRevision");
          });
      })
      .join("conversation_participants as cp", function participant() {
        this.on("cp.conversationId", "=", "c.conversationId").andOnVal("cp.userId", "=", input.userId);
      })
      .leftJoin("conversation_recall_preferences as p", "p.userId", "cp.userId")
      .modify(query => restrictToJournal(query, this.knexClient, input))
      .where("c.id", input.chunkId)
      .where("c.conversationId", input.conversationId)
      .where("cp.participantType", "user")
      .whereRaw('COALESCE(p."enabled", ?) = ?', [input.defaultEnabled, true])
      .select("c.*")
      .first();
    if (!chunk || Number(chunk.startSequence) !== input.startSequence || Number(chunk.endSequence) !== input.endSequence) return null;

    const conversation = await this.authorizeConversation(input);
    if (!conversation) return null;
    const title = sanitizeConversationRecallTitle(conversation.title);
    const rows = await this.knexClient("conversation_recall_chunk_sources as cs")
      .join("messages as m", "m.id", "cs.messageId")
      .select("cs.*", "m.content", "m.role as canonicalRole", "m.sequence as canonicalSequence", "m.timestamp as canonicalTimestamp", "m.conversationId")
      .where("cs.chunkId", input.chunkId)
      .orderBy("cs.ordinal", "asc");
    if (rows.length !== Number(chunk.sourceCount)) return null;

    const spans: ConversationRecallSourceSpan[] = [];
    const evidence: ConversationRecallEvidenceMessage[] = [];
    for (const row of rows) {
      const canonical = this.validateSourceRow(row, input.conversationId);
      if (!canonical) return null;
      spans.push(canonical.span);
      // A legacy undated assistant reply participates in hash validation only.
      // Do not present its index sentinel as a real date.
      if (row.canonicalTimestamp !== null) evidence.push(canonical.evidence);
    }

    const reconstructedBody = renderConversationRecallSourceSpans(spans);
    const reconstructedEmbeddingText = `Conversation: ${title}\n\n${reconstructedBody}`;
    if (reconstructedBody !== chunk.body || reconstructedEmbeddingText !== chunk.embeddingText) return null;
    if (hashConversationRecallText(reconstructedEmbeddingText) !== chunk.contentHash) return null;

    const bounded = this.boundEvidenceFromStart(evidence, input.maximumTokens);
    if (bounded.length === 0) return null;
    return this.createResult(input.conversationId, title, bounded);
  }

  async getRecentConversations(input: Parameters<ConversationRecallCanonicalRepository["getRecentConversations"]>[0]): Promise<{ conversations: readonly ConversationRecallRecentConversation[]; nextCursor?: string }> {
    const dateRange = { dateFrom: input.dateFrom, dateTo: input.dateTo };
    const filteredByDate = !!input.dateFrom || !!input.dateTo || !!input.continuationFrom;
    const cursor = input.cursor ? this.decodeRecentCursor(input.cursor, dateRange, input.contextScope ?? PERSONAL_CONTEXT_SCOPE) : undefined;
    const query = this.knexClient("conversations as c")
      .join("conversation_participants as cp", function participant() {
        this.on("cp.conversationId", "=", "c.id").andOnVal("cp.userId", "=", input.userId);
      })
      .leftJoin("conversation_recall_preferences as p", "p.userId", "cp.userId")
      .select("c.id", "c.title", "c.createdAt", "c.lastActivityAt")
      .where('c.purpose', 'chat').where('c.fresh', false)
      .modify(query => applyContextScope(query, 'c.projectId', input.userId, input.contextScope ?? PERSONAL_CONTEXT_SCOPE))
      .where("cp.participantType", "user")
      .whereRaw('COALESCE(p."enabled", ?) = ?', [input.defaultEnabled, true])
      .limit(input.limit + 1);

    if (input.continuationFrom) {
      if (!input.continuationRun || input.contextScope?.fresh) return { conversations: [] };
      const origin = await this.knexClient('conversations as origin')
        .join('runs as r', 'r.conversationId', 'origin.id')
        .where({
          'origin.id': input.continuationFrom, 'origin.userId': input.userId,
          'origin.purpose': 'chat', 'origin.fresh': false, 'r.id': input.continuationRun,
          'r.userId': input.userId, 'r.origin': 'interactive',
        })
        .whereNull('origin.sourceServiceUserId')
        .whereNull('r.subagentId')
        .first('origin.assistantId');
      if (!origin) return { conversations: [] };
      query.whereNot('c.id', input.continuationFrom)
        .whereNull('c.sourceServiceUserId')
        .where({ 'c.userId': input.userId, 'c.assistantId': origin.assistantId ?? null });
    }

    if (filteredByDate) {
      const matchingActivity = this.knexClient("messages as rm")
        .join("conversation_participants as rcp", function matchingParticipant() {
          this.on("rcp.conversationId", "=", "rm.conversationId").andOnVal("rcp.userId", "=", input.userId);
        })
        .select("rm.conversationId")
        .max({ matchedActivityAt: "rm.timestamp" })
        .where("rcp.participantType", "user")
        .whereIn("rm.role", ["user", "assistant"])
        .whereNotNull("rm.sequence")
        .groupBy("rm.conversationId");
      if (input.dateFrom) matchingActivity.where("rm.timestamp", ">=", input.dateFrom);
      if (input.dateTo) matchingActivity.where("rm.timestamp", "<=", input.dateTo);
      query
        .join(matchingActivity.as("matched"), "matched.conversationId", "c.id")
        .select("matched.matchedActivityAt")
        .orderBy("matched.matchedActivityAt", "desc")
        .orderBy("c.id", "asc");
      if (cursor) {
        query.andWhere(builder => builder
          .where("matched.matchedActivityAt", "<", cursor.activityAt)
          .orWhere(subquery => subquery
            .where("matched.matchedActivityAt", cursor.activityAt)
            .andWhere("c.id", ">", cursor.id)));
      }
    } else {
      query
        .orderByRaw('COALESCE(c."lastActivityAt", c."createdAt") DESC')
        .orderBy("c.id", "asc");
      if (cursor) {
        query.andWhere(builder => builder
          .whereRaw('COALESCE(c."lastActivityAt", c."createdAt") < ?', [cursor.activityAt])
          .orWhere(subquery => subquery
            .whereRaw('COALESCE(c."lastActivityAt", c."createdAt") = ?', [cursor.activityAt])
            .andWhere("c.id", ">", cursor.id)));
      }
    }
    if (this.isPostgres()) {
      query.select(this.knexClient.raw(filteredByDate
        ? 'CAST("matched"."matchedActivityAt" AS text) AS "cursorActivityAt"'
        : 'CAST(COALESCE(c."lastActivityAt", c."createdAt") AS text) AS "cursorActivityAt"'));
    }
    const rows = await query;
    const pageRows = rows.slice(0, input.limit);
    const page: ConversationRecallRecentConversation[] = pageRows.map((row: { id: string; title: string; createdAt: Date | string; lastActivityAt?: Date | string }) => ({
      conversationId: row.id,
      title: sanitizeConversationRecallTitle(row.title),
      createdAt: this.toDate(row.createdAt),
      lastActivityAt: this.toDate(row.lastActivityAt ?? row.createdAt),
    }));
    const last = page.at(-1);
    const lastRow = pageRows.at(-1);
    const cursorActivityAt = lastRow ? this.resolveRecentCursorActivity(lastRow, filteredByDate) : undefined;
    return {
      conversations: input.continuationFrom ? await Promise.all(page.map(async item => {
        const history = this.baseHistoryQuery(item.conversationId).limit(7);
        if (input.dateFrom) history.where('timestamp', '>=', input.dateFrom);
        if (input.dateTo) history.where('timestamp', '<=', input.dateTo);
        const recent = await this.buildHistoryPage(input.userId, await history, undefined, 500, 6, input.contextScope ?? PERSONAL_CONTEXT_SCOPE);
        if (!await this.authorizeConversation({ ...input, conversationId: item.conversationId })) {
          throw new ConversationRecallValidationError('Conversation access changed. Retry the lookup.');
        }
        return { ...item, evidence: recent.messages, incomplete: !!recent.nextCursor };
      })) : page,
      nextCursor: rows.length > input.limit && last && cursorActivityAt
        ? this.encodeRecentCursor(cursorActivityAt, last.conversationId, dateRange, input.contextScope ?? PERSONAL_CONTEXT_SCOPE)
        : undefined,
    };
  }

  async getConversationHistory(input: Parameters<ConversationRecallCanonicalRepository["getConversationHistory"]>[0]): Promise<ConversationRecallHistoryPage | null> {
    const conversation = await this.authorizeConversation(input);
    if (!conversation) return null;
    if (input.cursor && input.beforeSequence !== undefined) {
      throw new ConversationRecallValidationError("cursor and beforeSequence cannot be used together");
    }

    const cursor = input.cursor ? this.decodeHistoryCursor(input.cursor, input.conversationId, input.contextScope ?? PERSONAL_CONTEXT_SCOPE) : undefined;
    const rows = cursor
      ? await this.loadHistoryFromCursor(cursor, input.maxMessages)
      : await this.loadHistoryRows(input.conversationId, input.beforeSequence, input.maxMessages);
    if (cursor && (rows.length === 0 || rows[0].id !== cursor.messageId)) {
      throw new ConversationRecallValidationError("Conversation history cursor is stale");
    }

    const page = await this.buildHistoryPage(input.userId, rows, cursor, input.maximumTokens, input.maxMessages, input.contextScope ?? PERSONAL_CONTEXT_SCOPE);
    return {
      conversationId: input.conversationId,
      title: sanitizeConversationRecallTitle(conversation.title),
      messages: [...page.messages].reverse(),
      nextBeforeSequence: page.nextCursor ? page.nextBeforeSequence : undefined,
      nextCursor: page.nextCursor,
    };
  }

  async getRecapSourcePage(
    input: Parameters<ConversationRecallCanonicalRepository["getRecapSourcePage"]>[0],
  ): Promise<ConversationRecapSourcePage | null> {
    const conversation = await this.authorizeConversationMetadata(input);
    if (!conversation) return null;
    const query = this.knexClient<CanonicalMessageRow>("messages")
      .where({ conversationId: input.conversationId })
      .whereIn("role", ["user", "assistant"])
      .whereNotNull("sequence")
      .orderBy("sequence", "asc")
      .orderBy("id", "asc")
      .limit(input.limit + 1);
    if (input.afterSequence !== undefined) query.where("sequence", ">", input.afterSequence);
    if (input.dateFrom) query.where("timestamp", ">=", input.dateFrom);
    if (input.dateTo) query.where("timestamp", "<=", input.dateTo);
    const rows = await query;
    const pageRows = rows.slice(0, input.limit);
    const messages = pageRows
      .map(row => this.toRecapSourceMessage(row))
      .filter((message): message is ConversationRecapSourceMessage => message !== undefined);
    return {
      conversationId: input.conversationId,
      title: sanitizeConversationRecallTitle(conversation.title),
      createdAt: this.toDate(conversation.createdAt),
      lastActivityAt: this.toDate(conversation.lastActivityAt ?? conversation.createdAt),
      messages,
      nextAfterSequence: rows.length > input.limit ? Number(pageRows.at(-1)?.sequence) : undefined,
    };
  }

  async revalidateRecapSources(
    input: Parameters<ConversationRecallCanonicalRepository["revalidateRecapSources"]>[0],
  ): Promise<readonly ConversationRecapSourceConversation[] | null> {
    const citationsByMessage = new Map<string, ConversationRecapCitation>();
    for (const citation of input.citations) citationsByMessage.set(citation.messageId, citation);
    const result: ConversationRecapSourceConversation[] = [];
    for (const source of input.conversations) {
      const conversation = await this.authorizeConversationMetadata({
        contextScope: input.contextScope,
        userId: input.userId,
        defaultEnabled: input.defaultEnabled,
        conversationId: source.conversationId,
      });
      if (!conversation) return null;
      const expectedMessages = source.messages.filter(message => citationsByMessage.has(message.messageId));
      const rows = expectedMessages.length === 0
        ? []
        : await this.knexClient<CanonicalMessageRow>("messages")
          .where({ conversationId: source.conversationId })
          .whereIn("id", expectedMessages.map(message => message.messageId));
      if (rows.length !== expectedMessages.length) return null;
      const currentById = new Map(rows.map(row => [row.id, this.toRecapSourceMessage(row)]));
      const messages: ConversationRecapSourceMessage[] = [];
      for (const expected of expectedMessages) {
        const current = currentById.get(expected.messageId);
        const citation = citationsByMessage.get(expected.messageId);
        if (!current || !citation || current.sequence !== expected.sequence || current.role !== expected.role
          || current.createdAt.getTime() !== expected.createdAt.getTime()
          || !isWithinConversationRecallDateRange(current.createdAt, input)
          || current.contentHash !== expected.contentHash || !current.text.includes(citation.quote)) return null;
        messages.push(current);
      }
      result.push({
        conversationId: source.conversationId,
        title: sanitizeConversationRecallTitle(conversation.title),
        createdAt: this.toDate(conversation.createdAt),
        lastActivityAt: this.toDate(conversation.lastActivityAt ?? conversation.createdAt),
        messages,
      });
    }
    return result;
  }

  private validateSourceRow(row: Record<string, unknown>, conversationId: string): { span: ConversationRecallSourceSpan; evidence: ConversationRecallEvidenceMessage } | undefined {
    if (row.conversationId !== conversationId || row.canonicalRole !== row.role || Number(row.canonicalSequence) !== Number(row.sequence)) return undefined;
    if (row.role !== "user" && row.role !== "assistant") return undefined;
    const text = this.extractRowText(row.content);
    const startOffset = Number(row.startOffset);
    const endOffset = Number(row.endOffset);
    if (!text || containsSensitiveConversationRecallText(text) || hashConversationRecallText(text) !== row.contentHash) return undefined;
    if (!this.isValidSpan(text, startOffset, endOffset)) return undefined;
    // getCanonicalConversation indexes a null SQL timestamp as new Date(0).
    // Never infer a date for an owner statement or accept a changed timestamp.
    const undatedReply = row.canonicalTimestamp === null && row.role === "assistant";
    const timestamp = undatedReply ? new Date(0) : this.toDate(row.canonicalTimestamp);
    if (timestamp.getTime() !== this.toDate(row.messageTimestamp).getTime()) return undefined;
    const excerpt = text.slice(startOffset, endOffset);
    const span: ConversationRecallSourceSpan = {
      messageId: String(row.messageId),
      conversationId,
      sequence: Number(row.sequence),
      role: row.role,
      text: excerpt,
      timestamp,
      contentHash: String(row.contentHash),
      startOffset,
      endOffset,
    };
    return {
      span,
      evidence: {
        messageId: span.messageId,
        sequence: span.sequence,
        role: span.role,
        text: span.text,
        createdAt: span.timestamp,
        excerpted: startOffset > 0 || endOffset < text.length,
        sourceStartOffset: startOffset,
        sourceEndOffset: endOffset,
      },
    };
  }

  private async authorizeConversation(input: { contextScope?: ContextScope; userId: string; defaultEnabled: boolean; conversationId: string }): Promise<{ title: string } | undefined> {
    return this.knexClient("conversations as c")
      .where('c.purpose', 'chat').where('c.fresh', false)
      .modify(query => applyContextScope(query, 'c.projectId', input.userId, input.contextScope ?? PERSONAL_CONTEXT_SCOPE))
      .join("conversation_participants as cp", function participant() {
        this.on("cp.conversationId", "=", "c.id").andOnVal("cp.userId", "=", input.userId);
      })
      .leftJoin("conversation_recall_preferences as p", "p.userId", "cp.userId")
      .where("c.id", input.conversationId)
      .where("cp.participantType", "user")
      .whereRaw('COALESCE(p."enabled", ?) = ?', [input.defaultEnabled, true])
      .select("c.title")
      .first();
  }

  private async authorizeConversationMetadata(input: { contextScope?: ContextScope; userId: string; defaultEnabled: boolean; conversationId: string }): Promise<{
    title: string;
    createdAt: Date | string;
    lastActivityAt?: Date | string;
  } | undefined> {
    return this.knexClient("conversations as c")
      .where('c.purpose', 'chat').where('c.fresh', false)
      .modify(query => applyContextScope(query, 'c.projectId', input.userId, input.contextScope ?? PERSONAL_CONTEXT_SCOPE))
      .join("conversation_participants as cp", function participant() {
        this.on("cp.conversationId", "=", "c.id").andOnVal("cp.userId", "=", input.userId);
      })
      .leftJoin("conversation_recall_preferences as p", "p.userId", "cp.userId")
      .where("c.id", input.conversationId)
      .where("cp.participantType", "user")
      .whereRaw('COALESCE(p."enabled", ?) = ?', [input.defaultEnabled, true])
      .select("c.title", "c.createdAt", "c.lastActivityAt")
      .first();
  }

  private toRecapSourceMessage(row: CanonicalMessageRow): ConversationRecapSourceMessage | undefined {
    if ((row.role !== "user" && row.role !== "assistant") || row.sequence === undefined || row.sequence === null) return undefined;
    const text = this.extractRowText(row.content);
    const createdAt = recordedMessageTime(row.timestamp);
    if (!createdAt || !text || containsSensitiveConversationRecallText(text)) return undefined;
    return {
      messageId: row.id,
      conversationId: row.conversationId,
      sequence: Number(row.sequence),
      role: row.role,
      text,
      createdAt,
      contentHash: hashConversationRecallText(text),
    };
  }

  private async loadHistoryRows(conversationId: string, beforeSequence: number | undefined, maxMessages: number): Promise<CanonicalMessageRow[]> {
    const query = this.baseHistoryQuery(conversationId).limit(maxMessages + 1);
    if (beforeSequence !== undefined) query.where("sequence", "<", beforeSequence);
    return query;
  }

  private async loadHistoryFromCursor(cursor: HistoryCursor, maxMessages: number): Promise<CanonicalMessageRow[]> {
    const target = await this.knexClient<CanonicalMessageRow>("messages")
      .where({ id: cursor.messageId, conversationId: cursor.conversationId })
      .whereIn("role", ["user", "assistant"])
      .whereNotNull("sequence")
      .first();
    if (!target || Number(target.sequence) !== cursor.sequence) {
      throw new ConversationRecallValidationError("Conversation history cursor is stale");
    }
    const text = this.extractRowText(target.content);
    if (!text || hashConversationRecallText(text) !== cursor.contentHash || cursor.endOffset > text.length || cursor.endOffset <= 0) {
      throw new ConversationRecallValidationError("Conversation history cursor is stale");
    }
    const older = await this.baseHistoryQuery(cursor.conversationId)
      .where("sequence", "<", cursor.sequence)
      .limit(maxMessages);
    return [target, ...older];
  }

  private baseHistoryQuery(conversationId: string) {
    return this.knexClient<CanonicalMessageRow>("messages")
      .where({ conversationId })
      .whereIn("role", ["user", "assistant"])
      .whereNotNull("sequence")
      .orderBy("sequence", "desc");
  }

  private async buildHistoryPage(
    userId: string,
    rows: readonly CanonicalMessageRow[],
    cursor: HistoryCursor | undefined,
    maximumTokens: number,
    maxMessages: number,
    contextScope: ContextScope,
  ): Promise<{ messages: ConversationRecallHistoryMessage[]; nextCursor?: string; nextBeforeSequence?: number }> {
    const times = await readMessageTimes(this.knexClient, userId, rows);
    const messages: ConversationRecallHistoryMessage[] = [];
    let remaining = maximumTokens;
    let processedRows = 0;
    let nextCursor: string | undefined;

    for (const row of rows) {
      if (processedRows >= maxMessages) {
        const text = this.extractRowText(row.content);
        if (text) nextCursor = this.encodeHistoryCursor(row, text, text.length, contextScope);
        break;
      }
      processedRows += 1;
      if (row.role !== "user" && row.role !== "assistant") continue;
      const text = this.extractRowText(row.content);
      if (!text || containsSensitiveConversationRecallText(text)) continue;
      const contentHash = hashConversationRecallText(text);
      const endOffset = cursor && row.id === cursor.messageId ? cursor.endOffset : text.length;
      if (cursor && row.id === cursor.messageId && contentHash !== cursor.contentHash) {
        throw new ConversationRecallValidationError("Conversation history cursor is stale");
      }
      if (!this.isValidSpan(text, 0, endOffset)) {
        throw new ConversationRecallValidationError("Conversation history cursor is stale");
      }

      const roleTokens = this.tokens.count(`${row.role === "user" ? "User" : "Assistant"}: `);
      const available = remaining - roleTokens;
      if (available <= 0) {
        nextCursor = this.encodeHistoryCursor(row, text, endOffset, contextScope);
        break;
      }
      const source = text.slice(0, endOffset);
      const span = this.tokens.count(source) <= available
        ? { text: source, startOffset: 0, endOffset }
        : this.takeSuffixSpan(text, endOffset, available);
      const fragmentText = span.text.trim();
      if (!fragmentText) {
        nextCursor = this.encodeHistoryCursor(row, text, endOffset, contextScope);
        break;
      }
      const createdAt = times.get(row.id);
      messages.push({
        messageId: row.id,
        sequence: Number(row.sequence),
        role: row.role,
        text: fragmentText,
        ...(createdAt && { createdAt }),
        excerpted: span.startOffset > 0 || span.endOffset < text.length,
      });
      remaining -= this.tokens.count(`${row.role}: ${fragmentText}`);
      if (span.startOffset > 0) {
        nextCursor = this.encodeHistoryCursor(row, text, span.startOffset, contextScope);
        break;
      }
      if (cursor && row.id === cursor.messageId && endOffset < text.length) {
        // Finish the cursor-targeted prefix before moving to an older canonical message.
        continue;
      }
    }

    if (!nextCursor && processedRows < rows.length) {
      const nextRow = rows[processedRows];
      const text = this.extractRowText(nextRow.content);
      if (text) nextCursor = this.encodeHistoryCursor(nextRow, text, text.length, contextScope);
    }
    const oldestSequence = messages.length > 0 ? Math.min(...messages.map(message => message.sequence)) : rows[0]?.sequence;
    return { messages, nextCursor, nextBeforeSequence: nextCursor && oldestSequence !== undefined ? Number(oldestSequence) : undefined };
  }

  private boundEvidenceFromStart(messages: readonly ConversationRecallEvidenceMessage[], maximumTokens: number): ConversationRecallEvidenceMessage[] {
    const result: ConversationRecallEvidenceMessage[] = [];
    let remaining = maximumTokens;
    for (const message of messages) {
      const role = message.role === "user" ? "User" : "Assistant";
      const available = remaining - this.tokens.count(`${role}: `);
      if (available <= 0) break;
      const spans = splitConversationRecallTextSpans(message.text, available, 0, this.tokens);
      const first = spans[0];
      if (!first) break;
      const sourceStart = message.sourceStartOffset ?? 0;
      result.push({
        ...message,
        text: first.text,
        excerpted: message.excerpted || first.startOffset > 0 || first.endOffset < message.text.length,
        sourceStartOffset: sourceStart + first.startOffset,
        sourceEndOffset: sourceStart + first.endOffset,
      });
      remaining -= this.tokens.count(`${role}: ${first.text}`);
      if (first.endOffset < message.text.length) break;
    }
    return result;
  }

  private takeSuffixSpan(text: string, endOffset: number, maximumTokens: number): { text: string; startOffset: number; endOffset: number } {
    let low = 0;
    let high = endOffset;
    let best = endOffset;
    while (low <= high) {
      const rawMiddle = Math.floor((low + high) / 2);
      const middle = this.normalizeUtf16Boundary(text, rawMiddle, "forward");
      if (this.tokens.count(text.slice(middle, endOffset)) <= maximumTokens) {
        best = middle;
        high = rawMiddle - 1;
      } else {
        low = rawMiddle + 1;
      }
    }
    let startOffset = this.normalizeUtf16Boundary(text, best, "forward");
    while (startOffset < endOffset && /\s/u.test(text[startOffset])) startOffset += 1;
    startOffset = this.normalizeUtf16Boundary(text, startOffset, "forward");
    return { text: text.slice(startOffset, endOffset), startOffset, endOffset };
  }

  private createResult(conversationId: string, title: string, messages: readonly ConversationRecallEvidenceMessage[]): ConversationRecallResult {
    return {
      conversationId,
      title,
      startSequence: Math.min(...messages.map(message => message.sequence)),
      endSequence: Math.max(...messages.map(message => message.sequence)),
      startedAt: new Date(Math.min(...messages.map(message => message.createdAt.getTime()))),
      endedAt: new Date(Math.max(...messages.map(message => message.createdAt.getTime()))),
      messages,
      tokenCount: this.countEvidence(title, messages),
    };
  }

  private countEvidence(title: string, messages: readonly ConversationRecallEvidenceMessage[]): number {
    return this.tokens.count(`${title}\n${messages.map(message => `${message.role}: ${message.text}`).join("\n\n")}`);
  }

  private extractRowText(content: unknown): string {
    try {
      const parsed = typeof content === "string" ? JSON.parse(content) : content;
      return extractConversationRecallText(parsed as Parameters<typeof extractConversationRecallText>[0]);
    } catch {
      return "";
    }
  }

  private toDate(value: unknown): Date {
    return new Date(typeof value === "number" ? value : String(value));
  }

  private isValidSpan(text: string, startOffset: number, endOffset: number): boolean {
    return Number.isInteger(startOffset) && Number.isInteger(endOffset)
      && startOffset >= 0 && endOffset > startOffset && endOffset <= text.length
      && this.normalizeUtf16Boundary(text, startOffset, "forward") === startOffset
      && this.normalizeUtf16Boundary(text, endOffset, "backward") === endOffset;
  }

  private normalizeUtf16Boundary(text: string, offset: number, direction: "forward" | "backward"): number {
    if (offset <= 0 || offset >= text.length) return offset;
    const previous = text.charCodeAt(offset - 1);
    const current = text.charCodeAt(offset);
    const split = previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff;
    return split ? offset + (direction === "forward" ? 1 : -1) : offset;
  }

  private assertCursorScope(captured: ContextScope | undefined, current: ContextScope): void {
    // Legacy cursors only represented personal/default reads. Never adopt one in a restricted context.
    const previous = captured ?? PERSONAL_CONTEXT_SCOPE;
    if (previous.version !== current.version || previous.mode !== current.mode || previous.projectId !== current.projectId) {
      throw new ConversationRecallValidationError('Cursor belongs to a different context. Start a new lookup.');
    }
  }

  private encodeRecentCursor(
    activityAt: string,
    id: string,
    dateRange: { dateFrom?: Date; dateTo?: Date },
    contextScope: ContextScope,
  ): string {
    const payload: RecentCursorPayload = {
      version: 3,
      contextScope,
      activityAt,
      id,
      ...(dateRange.dateFrom ? { dateFrom: dateRange.dateFrom.toISOString() } : {}),
      ...(dateRange.dateTo ? { dateTo: dateRange.dateTo.toISOString() } : {}),
    };
    return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  }

  private decodeRecentCursor(
    cursor: string,
    dateRange: { dateFrom?: Date; dateTo?: Date },
    contextScope: ContextScope,
  ): { activityAt: Date | string; id: string } {
    try {
      const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      this.assertCursorScope(parsed?.contextScope, contextScope);
      if (typeof parsed !== "object" || parsed === null
        || typeof parsed.activityAt !== "string"
        || typeof parsed.id !== "string"
        || parsed.id.trim().length === 0) {
        throw new Error("invalid");
      }
      const date = new Date(parsed.activityAt);
      if (!Number.isFinite(date.getTime())) throw new Error("invalid");
      if (parsed.version !== undefined && parsed.version !== 2 && parsed.version !== 3) throw new Error("invalid");
      if (parsed.version === 2 || parsed.version === 3) {
        const expectedDateFrom = dateRange.dateFrom?.toISOString();
        const expectedDateTo = dateRange.dateTo?.toISOString();
        if (parsed.dateFrom !== expectedDateFrom || parsed.dateTo !== expectedDateTo) {
          throw new ConversationRecallValidationError("Conversation recall cursor does not match the requested date range");
        }
      } else if (dateRange.dateFrom || dateRange.dateTo) {
        throw new ConversationRecallValidationError("Conversation recall cursor does not match the requested date range");
      }
      return {
        activityAt: parsed.version === 3 && this.isPostgres() ? parsed.activityAt : date,
        id: parsed.id,
      };
    } catch (error) {
      if (error instanceof ConversationRecallValidationError) throw error;
      throw new ConversationRecallValidationError("Invalid conversation recall cursor");
    }
  }

  private resolveRecentCursorActivity(row: Record<string, unknown>, filteredByDate: boolean): string {
    if (this.isPostgres() && typeof row.cursorActivityAt === "string" && row.cursorActivityAt.trim()) {
      return row.cursorActivityAt;
    }
    const value = filteredByDate ? row.matchedActivityAt : row.lastActivityAt ?? row.createdAt;
    return this.toDate(value).toISOString();
  }

  private isPostgres(): boolean {
    return this.knexClient.client.config.client === "pg";
  }

  private encodeHistoryCursor(row: CanonicalMessageRow, text: string, endOffset: number, contextScope: ContextScope): string {
    const payload: HistoryCursor = {
      version: 1,
      contextScope,
      conversationId: row.conversationId,
      messageId: row.id,
      sequence: Number(row.sequence),
      endOffset,
      contentHash: hashConversationRecallText(text),
    };
    return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  }

  private decodeHistoryCursor(cursor: string, conversationId: string, contextScope: ContextScope): HistoryCursor {
    try {
      const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      this.assertCursorScope(parsed?.contextScope, contextScope);
      if (parsed.version !== 1 || parsed.conversationId !== conversationId || typeof parsed.messageId !== "string"
        || !Number.isInteger(parsed.sequence) || !Number.isInteger(parsed.endOffset) || parsed.endOffset <= 0
        || typeof parsed.contentHash !== "string" || !/^[a-f0-9]{64}$/u.test(parsed.contentHash)) {
        throw new Error("invalid");
      }
      return parsed as HistoryCursor;
    } catch {
      throw new ConversationRecallValidationError("Invalid conversation history cursor");
    }
  }
}
