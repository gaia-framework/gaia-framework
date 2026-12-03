import crypto from 'node:crypto';
import {
  RealtimeEntryProjection,
  RealtimeEntryRole,
  RealtimeEntryStatus,
  RealtimeTimelineKind,
  RealtimeTimelineMetadata,
  RealtimeTimelineRole,
  RealtimeTimelineStatus,
  RealtimeTurnProjection,
} from '../../../domain/models/realtime/RealtimeTimelineMetadata.js';

interface TimelineContext {
  connectionId: string;
  conversationId?: string;
}

interface TimelineItemContext extends TimelineContext {
  providerItemId?: string;
  providerPreviousItemId?: string | null;
  providerResponseId?: string;
  providerOutputIndex?: number;
  contentItemId?: string;
  turnId?: string | null;
  turnUserItemId?: string | null;
  entryId?: string | null;
  visible?: boolean;
  role?: RealtimeTimelineRole;
  kind?: RealtimeTimelineKind;
  status?: RealtimeTimelineStatus;
}

interface RealtimeConnectionTimelineState {
  sessionId: string;
  conversationId?: string;
  nextReceivedSequence: number;
  nextEntryIndex: number;
  providerItemIdsToItemIds: Map<string, string>;
  metadataByItemId: Map<string, RealtimeTimelineMetadata>;
  itemIdsByRole: Map<RealtimeTimelineRole, string>;
  contentItemIdsByProviderItemId: Map<string, string>;
  turnsById: Map<string, RealtimeTurnProjection>;
  entriesById: Map<string, RealtimeEntryProjection>;
  activeTurn?: RealtimeTurnProjection;
  activeAssistantEntryIdByTurnId: Map<string, string>;
  lastVisibleEntryId?: string | null;
}

export class RealtimeTimelineProjector {
  private readonly statesByConnectionId = new Map<string, RealtimeConnectionTimelineState>();

  getUserItem(context: TimelineItemContext): RealtimeTimelineMetadata {
    return this.projectItem({
      ...context,
      role: 'user',
      kind: 'message',
      status: context.status ?? 'in_progress',
      visible: context.visible ?? true,
    });
  }

  getAssistantItem(context: TimelineItemContext): RealtimeTimelineMetadata {
    return this.projectItem({
      ...context,
      role: 'assistant',
      kind: 'message',
      status: context.status ?? 'in_progress',
      visible: context.visible ?? true,
    });
  }

  getToolItem(context: TimelineItemContext): RealtimeTimelineMetadata {
    return this.projectItem({
      ...context,
      role: 'tool',
      kind: context.kind ?? 'function_call',
      status: context.status ?? 'in_progress',
      visible: context.visible ?? true,
    });
  }

  markInterrupted(context: TimelineContext): RealtimeTurnProjection | undefined {
    const state = this.statesByConnectionId.get(context.connectionId);
    if (!state?.activeTurn || state.activeTurn.status !== 'open') {
      return undefined;
    }

    state.activeTurn = this.updateTurnStatus(state, state.activeTurn.id, 'interrupted');
    const activeEntryId = state.activeAssistantEntryIdByTurnId.get(state.activeTurn.id);
    if (activeEntryId) {
      this.updateEntryStatus(state, activeEntryId, 'interrupted');
    }
    return state.activeTurn;
  }

  markCompleted(context: TimelineContext): RealtimeTurnProjection | undefined {
    const state = this.statesByConnectionId.get(context.connectionId);
    if (!state?.activeTurn || state.activeTurn.status !== 'open') {
      return undefined;
    }

    state.activeTurn = this.updateTurnStatus(state, state.activeTurn.id, 'completed');
    return state.activeTurn;
  }

  markEntryCompleted(context: TimelineContext, timelineMetadata: RealtimeTimelineMetadata): RealtimeEntryProjection | undefined {
    const state = this.statesByConnectionId.get(context.connectionId);
    if (!state || !timelineMetadata.entryId) {
      return undefined;
    }

    const entry = this.updateEntryStatus(state, timelineMetadata.entryId, 'completed', timelineMetadata.itemId);
    if (timelineMetadata.turnId && state.activeAssistantEntryIdByTurnId.get(timelineMetadata.turnId) === timelineMetadata.entryId) {
      state.activeAssistantEntryIdByTurnId.delete(timelineMetadata.turnId);
    }
    return entry;
  }

  clearConnection(connectionId: string): void {
    this.statesByConnectionId.delete(connectionId);
  }

  private projectItem(context: TimelineItemContext): RealtimeTimelineMetadata {
    const state = this.getState(context);
    const itemId = this.resolveItemId(state, context);
    const existingMetadata = state.metadataByItemId.get(itemId);
    const contentItemId = this.resolveContentItemId(state, itemId, context, existingMetadata);
    const previousItemId = this.resolvePreviousItemId(state, context.providerPreviousItemId, existingMetadata);
    const role = context.role ?? null;
    const visible = context.visible !== false;
    const turn = this.projectTurn(state, itemId, role, previousItemId, context, existingMetadata);
    const entry = visible
      ? this.projectEntry(state, itemId, role, turn, context, existingMetadata)
      : undefined;
    const receivedSequence = state.nextReceivedSequence;
    state.nextReceivedSequence += 1;

    const metadata: RealtimeTimelineMetadata = {
      sessionId: state.sessionId,
      conversationId: state.conversationId,
      itemId,
      providerItemId: context.providerItemId ?? existingMetadata?.providerItemId ?? null,
      providerPreviousItemId: context.providerPreviousItemId ?? existingMetadata?.providerPreviousItemId ?? null,
      previousItemId,
      role,
      kind: context.kind ?? 'unknown',
      status: context.status ?? 'in_progress',
      contentItemId,
      turnId: turn?.id ?? null,
      turnUserItemId: turn?.userItemId ?? null,
      entryId: entry?.id ?? null,
      entryRole: entry?.role ?? null,
      entryStatus: entry?.status ?? null,
      entryIndex: entry?.entryIndex ?? null,
      previousEntryId: entry?.previousEntryId ?? null,
      visible,
      providerResponseId: context.providerResponseId ?? existingMetadata?.providerResponseId ?? null,
      providerOutputIndex: context.providerOutputIndex ?? existingMetadata?.providerOutputIndex ?? null,
      receivedSequence,
    };

    if (turn && !turn.timelineItemIds.includes(itemId)) {
      turn.timelineItemIds.push(itemId);
    }
    if (entry) {
      this.updateEntryLastTimelineItem(state, entry.id, itemId);
    }

    state.metadataByItemId.set(itemId, metadata);
    return metadata;
  }

  private getState(context: TimelineContext): RealtimeConnectionTimelineState {
    const existing = this.statesByConnectionId.get(context.connectionId);
    if (existing) {
      existing.conversationId = context.conversationId ?? existing.conversationId;
      return existing;
    }

    const state: RealtimeConnectionTimelineState = {
      sessionId: this.buildId('rt:session'),
      conversationId: context.conversationId,
      nextReceivedSequence: 0,
      nextEntryIndex: 0,
      providerItemIdsToItemIds: new Map<string, string>(),
      metadataByItemId: new Map<string, RealtimeTimelineMetadata>(),
      itemIdsByRole: new Map<RealtimeTimelineRole, string>(),
      contentItemIdsByProviderItemId: new Map<string, string>(),
      turnsById: new Map<string, RealtimeTurnProjection>(),
      entriesById: new Map<string, RealtimeEntryProjection>(),
      activeAssistantEntryIdByTurnId: new Map<string, string>(),
      lastVisibleEntryId: null,
    };
    this.statesByConnectionId.set(context.connectionId, state);
    return state;
  }

  private resolveItemId(state: RealtimeConnectionTimelineState, context: TimelineItemContext): string {
    if (context.providerItemId) {
      const existingItemId = state.providerItemIdsToItemIds.get(context.providerItemId);
      if (existingItemId) {
        return existingItemId;
      }

      const itemId = `rt:item:${context.providerItemId}`;
      state.providerItemIdsToItemIds.set(context.providerItemId, itemId);
      return itemId;
    }

    if (context.role) {
      const existingRoleItemId = state.itemIdsByRole.get(context.role);
      if (existingRoleItemId) {
        return existingRoleItemId;
      }

      const itemId = this.buildId('rt:item');
      state.itemIdsByRole.set(context.role, itemId);
      return itemId;
    }

    return this.buildId('rt:item');
  }

  private resolveContentItemId(
    state: RealtimeConnectionTimelineState,
    itemId: string,
    context: TimelineItemContext,
    existingMetadata?: RealtimeTimelineMetadata,
  ): string | null {
    if (context.contentItemId) {
      if (context.providerItemId) {
        state.contentItemIdsByProviderItemId.set(context.providerItemId, context.contentItemId);
      }
      return context.contentItemId;
    }

    if (existingMetadata?.contentItemId) {
      return existingMetadata.contentItemId;
    }

    if (context.providerItemId) {
      const existingContentItemId = state.contentItemIdsByProviderItemId.get(context.providerItemId);
      if (existingContentItemId) {
        return existingContentItemId;
      }

      const contentItemId = this.buildId('rt:content');
      state.contentItemIdsByProviderItemId.set(context.providerItemId, contentItemId);
      return contentItemId;
    }

    return itemId;
  }

  private resolvePreviousItemId(
    state: RealtimeConnectionTimelineState,
    providerPreviousItemId: string | null | undefined,
    existingMetadata?: RealtimeTimelineMetadata,
  ): string | null {
    if (existingMetadata?.previousItemId) {
      return existingMetadata.previousItemId;
    }

    if (!providerPreviousItemId) {
      return null;
    }

    return state.providerItemIdsToItemIds.get(providerPreviousItemId) ?? null;
  }

  private projectTurn(
    state: RealtimeConnectionTimelineState,
    itemId: string,
    role: RealtimeTimelineRole | null,
    previousItemId: string | null,
    context: TimelineItemContext,
    existingMetadata?: RealtimeTimelineMetadata,
  ): RealtimeTurnProjection | undefined {
    if (role === 'user' && !existingMetadata?.turnId && !context.turnId) {
      const turn = this.getOrCreateTurn(
        state,
        this.buildStableId('rt:turn', state.sessionId, itemId),
        itemId,
      );
      state.activeTurn = turn;
      return turn;
    }

    const existingTurnId = existingMetadata?.turnId ?? context.turnId ?? this.findPreviousTurnId(state, previousItemId);
    if (existingTurnId) {
      const turn = this.getOrCreateTurn(state, existingTurnId, existingMetadata?.turnUserItemId ?? context.turnUserItemId ?? null);
      if (turn.status !== 'open') {
        turn.status = 'open';
        turn.completedAt = null;
      }
      state.activeTurn = turn;
      return turn;
    }

    if (role === 'user') {
      const turn = this.getOrCreateTurn(
        state,
        this.buildStableId('rt:turn', state.sessionId, itemId),
        itemId,
      );
      state.activeTurn = turn;
      return turn;
    }

    if (state.activeTurn?.status === 'open') {
      return state.activeTurn;
    }

    return undefined;
  }

  private projectEntry(
    state: RealtimeConnectionTimelineState,
    itemId: string,
    role: RealtimeTimelineRole | null,
    turn: RealtimeTurnProjection | undefined,
    context: TimelineItemContext,
    existingMetadata?: RealtimeTimelineMetadata,
  ): RealtimeEntryProjection | undefined {
    const existingEntryId = existingMetadata?.entryId ?? context.entryId ?? null;
    if (existingEntryId) {
      return this.getOrCreateEntry(state, existingEntryId, turn?.id ?? null, this.toEntryRole(role), itemId);
    }

    if (role === 'user') {
      return this.createEntry(state, turn?.id ?? null, 'user', itemId);
    }

    if (role === 'assistant' || role === 'tool') {
      const turnId = turn?.id ?? null;
      if (turnId) {
        const activeAssistantEntryId = state.activeAssistantEntryIdByTurnId.get(turnId);
        if (activeAssistantEntryId) {
          const activeEntry = state.entriesById.get(activeAssistantEntryId);
          if (activeEntry && activeEntry.status === 'open') {
            return activeEntry;
          }
        }
      }

      const entry = this.createEntry(state, turnId, 'assistant', itemId);
      if (turnId) {
        state.activeAssistantEntryIdByTurnId.set(turnId, entry.id);
      }
      return entry;
    }

    return undefined;
  }

  private findPreviousTurnId(state: RealtimeConnectionTimelineState, previousItemId: string | null): string | null {
    if (!previousItemId) {
      return null;
    }

    return state.metadataByItemId.get(previousItemId)?.turnId ?? null;
  }

  private getOrCreateTurn(
    state: RealtimeConnectionTimelineState,
    turnId: string,
    userItemId?: string | null,
  ): RealtimeTurnProjection {
    const existing = state.turnsById.get(turnId);
    if (existing) {
      if (userItemId && !existing.userItemId) {
        existing.userItemId = userItemId;
      }
      return existing;
    }

    const turn: RealtimeTurnProjection = {
      id: turnId,
      sessionId: state.sessionId,
      conversationId: state.conversationId,
      userItemId: userItemId ?? null,
      entryIds: [],
      timelineItemIds: [],
      status: 'open',
      startedAt: new Date().toISOString(),
    };
    state.turnsById.set(turn.id, turn);
    return turn;
  }

  private getOrCreateEntry(
    state: RealtimeConnectionTimelineState,
    entryId: string,
    turnId: string | null,
    role: RealtimeEntryRole,
    timelineItemId: string,
  ): RealtimeEntryProjection {
    const existing = state.entriesById.get(entryId);
    if (existing) {
      return existing;
    }

    return this.createEntry(state, turnId, role, timelineItemId, entryId);
  }

  private createEntry(
    state: RealtimeConnectionTimelineState,
    turnId: string | null,
    role: RealtimeEntryRole,
    timelineItemId: string,
    explicitEntryId?: string,
  ): RealtimeEntryProjection {
    const entry: RealtimeEntryProjection = {
      id: explicitEntryId ?? this.buildStableId('rt:entry', state.sessionId, turnId, role, timelineItemId),
      sessionId: state.sessionId,
      conversationId: state.conversationId,
      turnId,
      role,
      status: 'open',
      entryIndex: state.nextEntryIndex,
      previousEntryId: state.lastVisibleEntryId ?? null,
      firstTimelineItemId: timelineItemId,
      lastTimelineItemId: timelineItemId,
      startedAt: new Date().toISOString(),
    };
    state.nextEntryIndex += 1;
    state.entriesById.set(entry.id, entry);
    state.lastVisibleEntryId = entry.id;

    if (turnId) {
      const turn = state.turnsById.get(turnId);
      if (turn && !turn.entryIds.includes(entry.id)) {
        turn.entryIds.push(entry.id);
      }
    }

    return entry;
  }

  private updateEntryLastTimelineItem(state: RealtimeConnectionTimelineState, entryId: string, timelineItemId: string): void {
    const entry = state.entriesById.get(entryId);
    if (entry) {
      entry.lastTimelineItemId = timelineItemId;
    }
  }

  private updateTurnStatus(
    state: RealtimeConnectionTimelineState,
    turnId: string,
    status: RealtimeTurnProjection['status'],
  ): RealtimeTurnProjection {
    const turn = state.turnsById.get(turnId);
    if (!turn) {
      throw new Error(`Realtime turn ${turnId} does not exist`);
    }

    turn.status = status;
    turn.completedAt = new Date().toISOString();
    return turn;
  }

  private updateEntryStatus(
    state: RealtimeConnectionTimelineState,
    entryId: string,
    status: RealtimeEntryStatus,
    lastTimelineItemId?: string,
  ): RealtimeEntryProjection | undefined {
    const entry = state.entriesById.get(entryId);
    if (!entry) {
      return undefined;
    }

    entry.status = status;
    entry.completedAt = new Date().toISOString();
    if (lastTimelineItemId) {
      entry.lastTimelineItemId = lastTimelineItemId;
    }
    return entry;
  }

  private toEntryRole(role: RealtimeTimelineRole | null): RealtimeEntryRole {
    return role === 'user' ? 'user' : 'assistant';
  }

  private buildId(prefix: string): string {
    return `${prefix}:${crypto.randomUUID()}`;
  }

  private buildStableId(prefix: string, ...parts: Array<string | null | undefined>): string {
    const hash = crypto.createHash('sha256')
      .update(parts.map(part => part ?? '').join(':'))
      .digest('hex')
      .slice(0, 32);

    return `${prefix}:${hash}`;
  }
}
