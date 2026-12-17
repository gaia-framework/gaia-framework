import { approvedTrackingContext, trackingControl } from '../../../../tools/registry/TrackingDecision.js';
import { ToolExecutionFailure, toModelVisibleToolFailure } from '../../../../tools/executors/ToolExecutionFailure.js';
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { EventDispatcher } from "../../../base/realtime/RealtimeEventDispatcher.js";
import { OpenAIRealtimeEventHandlerMap } from "./OpenAIRealtimeEventHandlerMap.js";
import {
  ErrorEvent,
  SessionCreatedEvent,
  SessionUpdatedEvent,
  ConversationCreatedEvent,
  InputAudioBufferCommittedEvent,
  InputAudioBufferClearedEvent,
  InputAudioBufferSpeechStartedEvent,
  InputAudioBufferSpeechStoppedEvent,
  ConversationItemCreatedEvent,
  ConversationItemInputAudioTranscriptionDeltaEvent,
  ConversationItemInputAudioTranscriptionCompletedEvent,
  ConversationItemInputAudioTranscriptionFailedEvent,
  ConversationItemTruncatedEvent,
  ConversationItemDeletedEvent,
  ResponseCreatedEvent,
  ResponseDoneEvent,
  ResponseOutputItemAddedEvent,
  ResponseOutputItemDoneEvent,
  ResponseContentPartAddedEvent,
  ResponseContentPartDoneEvent,
  ResponseOutputTextDeltaEvent,
  ResponseOutputTextDoneEvent,
  ResponseFunctionCallArgumentsDeltaEvent,
  ResponseFunctionCallArgumentsDoneEvent,
  RateLimitsUpdatedEvent,
  ResponseOutputAudioDeltaEvent,
  ResponseOutputAudioDoneEvent,
  ResponseOutputAudioTranscriptDeltaEvent,
  ResponseOutputAudioTranscriptDoneEvent,
  ServerEvent,
  ConversationItem,
} from "./types.js";
import { WebSocketService } from "../../../../../../domain/ports/services/realtime/WebSocketService.js";
import { ToolExecutor } from "../../../../tools/base/ToolExecutor.js";
import { ToolRegistry } from "../../../../tools/registry/ToolRegistry.js";
import { MessageAppService } from "../../../../../../application/services/messages/MessageAppService.js";
import { ConnectionContextService } from "../../../../../../domain/ports/services/realtime/ConnectionContextService.js";
import type { ConversationResponseNotificationService } from '../../../../../../../shared/application/services/notifications/ConversationResponseNotificationService.js';
import crypto from 'node:crypto';
import { createNativePendingApproval, NativeRealtimeApprovalStore, type NativeApprovalDecisionResult as RealtimeApprovalDecisionResult } from '../../../base/realtime/NativeRealtimeApprovalStore.js';
import { ContentItem, MessageRealtimeMetadata, ToolInvocationContentItem } from "../../../../../../domain/models/messages/Message.js";
import { WebSocketErrorPayload, WebSocketResponsePayload } from "../../../../../../../shared/types/WebSocketEventPayload.js";
import { OpenAIRealtimeDisplayContentBuilder } from "./OpenAIRealtimeDisplayContentBuilder.js";
import { RealtimeTimelineProjector } from "../../../../../../application/services/realtime/RealtimeTimelineProjector.js";
import { RealtimeTimelineMetadata } from "../../../../../../domain/models/realtime/RealtimeTimelineMetadata.js";
import type { ToolArgumentDisplay } from "../../../../../../domain/models/tools/ToolArgumentDisplay.js";
import type { PendingRunApproval, RunApprovalJsonValue } from "../../../../../../domain/models/runs/RunApproval.js";
import type { RealtimeToolApprovalDecisionInput } from "../../../../../../domain/ports/speech/RealtimeProvider.js";
import type { RealtimeConversationHistoryReplayItem } from "./OpenAIRealtimeConversationHistorySender.js";
import { RealtimeWorkingContextRegistry } from "../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js";
import type { ToolExecutionContext } from "../../../../../../domain/models/tools/ToolExecutionContext.js";
import { createToolExecutionContext } from "../../../../../../domain/services/tools/ToolExecutionContextPolicy.js";
import {
  RealtimeAudioArchive,
  RealtimeAudioArchiveService,
  type RealtimeAudioArchiveOutcome,
} from "./RealtimeAudioArchiveService.js";
import type { ContentMediaService } from "../../../../../../domain/ports/services/media/ContentMediaService.js";

interface PendingUserTranscript {
  connectionId: string;
  timelineMetadata: RealtimeTimelineMetadata;
  text: string;
}

interface RealtimeApprovalCheckpoint {
  approvalRequestId: string;
  checkpointId: string;
  connectionId: string;
  userId: string;
  conversationId?: string | null;
  toolExecutionContext: ToolExecutionContext;
  responseId: string;
  providerOutputItemId: string;
  providerToolCallId: string;
  turnId: string | null;
  turnUserItemId: string | null;
  functionName: string;
  rawArguments: string;
  pendingApproval: PendingRunApproval;
  contentItem: ToolInvocationContentItem;
  status: 'pending' | 'approved' | 'rejected' | 'executing' | 'completed' | 'failed';
  decisionIntent?: RealtimeApprovalDecisionIntent;
}

interface RealtimeTurnBinding {
  turnId: string | null;
  turnUserItemId: string | null;
}

interface RealtimeApprovalDecisionIntent {
  decision: 'approve' | 'reject';
  source: 'ui' | 'model';
  userId: string;
  decidedAt: string;
  providerCueSent: boolean;
}

interface RealtimeApprovalDecisionIntentResult {
  checkpoint?: RealtimeApprovalCheckpoint;
  alreadyResolved: boolean;
  alreadyRecorded: boolean;
}

interface PersistedDisplayContentOwner {
  messageId: string;
  content: ContentItem[];
  userId: string;
  conversationId?: string | null;
}

interface PendingDisplayContent {
  responseId: string;
  turnId: string | null;
  entryId: string | null;
  contentItem: ContentItem;
}

interface PendingAssistantTextContentPart {
  contentIndex: number;
  outputIndex: number;
  contentType: 'text' | 'audio';
  text: string;
}

interface PendingAssistantTextOutput {
  connectionId: string;
  responseId: string;
  itemId: string;
  outputIndex: number;
  phase?: string;
  contentParts: Map<number, PendingAssistantTextContentPart>;
}

type RealtimeToolContinuationMode = 'immediate' | 'after_client_playback';
type RealtimeApprovalDecisionMode = 'provider_tool' | 'direct_tool_output';

export interface OpenAIRealtimeEventHandlerRegistryOptions {
  toolContinuationMode?: RealtimeToolContinuationMode;
  approvalDecisionMode?: RealtimeApprovalDecisionMode;
  audioPersistenceEnabled?: boolean;
  audioArchive?: RealtimeAudioArchive;
}

interface PendingClientPlaybackContinuation {
  connectionId: string;
  responseId?: string;
  reason: 'tool_outputs_ready' | 'approval_decision_cue';
  createdAt: string;
}

export class OpenAIRealtimeEventHandlerRegistry {
  private readonly selectedFunctions = new Map<string, readonly string[]>();

  public configureToolSelection(connectionId: string, names: readonly string[]): void {
    this.selectedFunctions.set(connectionId, Object.freeze([...names]));
  }

  private readonly outputItemsById: Map<string, ConversationItem> = new Map();
  private readonly outputItemIdsByResponseKey: Map<string, Set<string>> = new Map();
  private readonly pendingDisplayContentByConnectionId: Map<string, PendingDisplayContent[]> = new Map();
  private readonly pendingAssistantTextOutputsByKey: Map<string, PendingAssistantTextOutput> = new Map();
  private readonly persistedDisplayContentOwnersByConnectionId = new Map<string, Map<string, PersistedDisplayContentOwner>>();
  private readonly pendingUserTranscriptsByTimelineItemId = new Map<string, PendingUserTranscript>();
  private readonly savingUserTranscriptMessagesBySourceKey = new Map<string, Promise<unknown | undefined>>();
  private readonly savedUserTranscriptSourceKeys = new Set<string>();
  private readonly emittedCanonicalEntryIds = new Set<string>();
  private readonly nativeApprovals = new NativeRealtimeApprovalStore<RealtimeApprovalCheckpoint>();
  private readonly pendingApprovalCueConnections = new Set<string>();
  private readonly pendingApprovalCueMessagesByConnectionId = new Map<string, string>();
  private readonly approvalCueResponseIdsByConnectionId = new Map<string, string>();
  private readonly pendingHistoryReplayItemsByConnectionId = new Map<string, RealtimeConversationHistoryReplayItem[]>();
  private readonly canonicalMessageIdsByProviderItemKey = new Map<string, string>();
  // A previous tool can finish after a new user turn but before a playback
  // waiter exists. Keep its actual result, suppress only the stale follow-up.
  private readonly responsePlayback = new Map<string, Map<string, boolean>>();
  private readonly pendingClientPlaybackContinuationsById = new Map<string, PendingClientPlaybackContinuation>();
  private readonly directToolOutputTurnBindingsByProviderCallId = new Map<string, RealtimeTurnBinding>();
  private readonly displayContentBuilder: OpenAIRealtimeDisplayContentBuilder;
  private readonly realtimeTimelineProjector = new RealtimeTimelineProjector();
  private readonly toolContinuationMode: RealtimeToolContinuationMode;
  private readonly approvalDecisionMode: RealtimeApprovalDecisionMode;
  private readonly audioArchive: RealtimeAudioArchive;

  constructor(
    private readonly dispatcher: EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>,
    private readonly loggerService: LoggerService,
    providerId: string,
    private readonly emitResponse: (payload: WebSocketResponsePayload) => void,
    private readonly emitError: (payload: WebSocketErrorPayload) => void,
    private readonly webSocketService: WebSocketService,
    private readonly toolExecutor: ToolExecutor,
    private readonly toolRegistry: ToolRegistry,
    private readonly messageAppService: MessageAppService,
    private readonly connectionContextService: ConnectionContextService,
    private readonly contentMediaService: ContentMediaService,
    private readonly conversationResponseNotificationService: ConversationResponseNotificationService,
    private readonly realtimeWorkingContextRegistry: RealtimeWorkingContextRegistry,
    options: OpenAIRealtimeEventHandlerRegistryOptions = {},
  ) {
    this.displayContentBuilder = new OpenAIRealtimeDisplayContentBuilder(providerId, toolRegistry);
    this.toolContinuationMode = options.toolContinuationMode ?? 'immediate';
    this.approvalDecisionMode = options.approvalDecisionMode ?? 'provider_tool';
    this.audioArchive = options.audioArchive ?? new RealtimeAudioArchiveService(
      loggerService,
      options.audioPersistenceEnabled ?? true,
    );
  }

  public async submitToolApprovalDecision(
    connectionId: string,
    input: RealtimeToolApprovalDecisionInput
  ): Promise<void> {
    const result = await this.recordRealtimeApprovalDecisionIntent(connectionId, input);
    if (result.alreadyResolved || result.alreadyRecorded) {
      return;
    }

    if (!result.checkpoint) {
      throw new Error('Realtime approval request not found');
    }

    const contentItem = this.emitApprovalCheckpointUpdate(
      result.checkpoint,
      input.decision === 'approve' ? 'approved' : 'denied'
    );
    await this.updatePersistedDisplayContent(connectionId, contentItem);

    const nativeTracking = result.checkpoint.functionName === trackingControl;
    if ((nativeTracking || this.approvalDecisionMode === 'direct_tool_output') && (input.source ?? 'ui') === 'ui') {
      await this.submitDirectToolApprovalDecision(connectionId, input, result.checkpoint);
      return;
    }

    const providerDecision = input.decision === 'approve' ? 'approved' : 'denied';
    const providerMessage = `The user selected ${providerDecision} for realtime approval request ${input.approvalRequestId}. Call submit_tool_approval_decision now with approvalRequestId ${JSON.stringify(input.approvalRequestId)} and decision ${JSON.stringify(providerDecision)}. Do not answer before calling that tool.`;

    this.pendingApprovalCueMessagesByConnectionId.set(connectionId, providerMessage);
    this.webSocketService.sendMessage(connectionId, {
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: providerMessage }],
      },
    });
    this.pendingApprovalCueConnections.add(connectionId);
    this.requestProviderResponseContinuation(connectionId, { reason: 'approval_decision_cue' });
    if (result.checkpoint.decisionIntent) {
      result.checkpoint.decisionIntent.providerCueSent = true;
    }
  }

  public async continueAfterClientPlayback(connectionId: string, continuationId: string, cancelled = false): Promise<void> {
    const continuation = this.pendingClientPlaybackContinuationsById.get(continuationId);
    if (!continuation) {
      this.loggerService.debug(`Ignoring unknown realtime playback continuation: ${continuationId}`);
      return;
    }

    if (continuation.connectionId !== connectionId) {
      this.loggerService.warn(`Ignoring realtime playback continuation ${continuationId} for unexpected connection ${connectionId}`);
      return;
    }

    this.pendingClientPlaybackContinuationsById.delete(continuationId);
    if (cancelled || Date.now() - Date.parse(continuation.createdAt) > 35_000) return;
    this.webSocketService.sendMessage(connectionId, { type: 'response.create' });
  }

  public registerProviderHistoryReplayItems(
    connectionId: string,
    replayItems: RealtimeConversationHistoryReplayItem[]
  ): void {
    this.realtimeWorkingContextRegistry.start(
      connectionId,
      this.connectionContextService.getConversationId(connectionId),
    );
    if (replayItems.every(item => !!item.messageId?.trim())) {
      this.realtimeWorkingContextRegistry.setKnownMessages(
        connectionId,
        replayItems.map(item => item.messageId!),
      );
    } else {
      this.realtimeWorkingContextRegistry.markUnknown(connectionId);
    }
    if (replayItems.length === 0) {
      return;
    }

    const pendingReplayItems = this.pendingHistoryReplayItemsByConnectionId.get(connectionId) ?? [];
    this.pendingHistoryReplayItemsByConnectionId.set(connectionId, [...pendingReplayItems, ...replayItems]);
  }

  public clearConnection(connectionId: string): void {
    this.nativeApprovals.clearConnection(connectionId);
    this.selectedFunctions.delete(connectionId);
    void this.audioArchive.abortConnection(connectionId);
    this.pendingDisplayContentByConnectionId.delete(connectionId);
    this.persistedDisplayContentOwnersByConnectionId.delete(connectionId);
    this.pendingApprovalCueConnections.delete(connectionId);
    this.pendingApprovalCueMessagesByConnectionId.delete(connectionId);
    this.approvalCueResponseIdsByConnectionId.delete(connectionId);
    this.pendingHistoryReplayItemsByConnectionId.delete(connectionId);
    this.realtimeWorkingContextRegistry.clear(connectionId);
    this.realtimeTimelineProjector.clearConnection(connectionId);

    this.responsePlayback.delete(connectionId);
    const directToolOutputBindingKeyPrefix = `${connectionId}:`;

    for (const providerCallKey of this.directToolOutputTurnBindingsByProviderCallId.keys()) {
      if (providerCallKey.startsWith(directToolOutputBindingKeyPrefix)) {
        this.directToolOutputTurnBindingsByProviderCallId.delete(providerCallKey);
      }
    }

    for (const [continuationId, continuation] of this.pendingClientPlaybackContinuationsById) {
      if (continuation.connectionId === connectionId) {
        this.pendingClientPlaybackContinuationsById.delete(continuationId);
      }
    }

    const outputItemKeyPrefix = `${connectionId}:`;

    for (const outputItemKey of this.outputItemsById.keys()) {
      if (outputItemKey.startsWith(outputItemKeyPrefix)) {
        this.outputItemsById.delete(outputItemKey);
      }
    }

    for (const providerItemKey of this.canonicalMessageIdsByProviderItemKey.keys()) {
      if (providerItemKey.startsWith(outputItemKeyPrefix)) {
        this.canonicalMessageIdsByProviderItemKey.delete(providerItemKey);
      }
    }

    for (const responseKey of this.outputItemIdsByResponseKey.keys()) {
      if (responseKey.startsWith(outputItemKeyPrefix)) {
        this.outputItemIdsByResponseKey.delete(responseKey);
      }
    }

    for (const assistantTextOutputKey of this.pendingAssistantTextOutputsByKey.keys()) {
      if (assistantTextOutputKey.startsWith(outputItemKeyPrefix)) {
        this.pendingAssistantTextOutputsByKey.delete(assistantTextOutputKey);
      }
    }

    for (const [timelineItemId, pendingTranscript] of this.pendingUserTranscriptsByTimelineItemId.entries()) {
      if (pendingTranscript.connectionId === connectionId) {
        this.pendingUserTranscriptsByTimelineItemId.delete(timelineItemId);
      }
    }
  }

  private getProviderCallBindingKey(connectionId: string, providerToolCallId: string): string {
    return `${connectionId}:${providerToolCallId}`;
  }

  private getToolExecutionContext(connectionId: string): ToolExecutionContext {
    const userId = this.connectionContextService.getUserId(connectionId) ?? 'N/A';
    const snapshot = this.realtimeWorkingContextRegistry.snapshot(connectionId);
    const conversationId = snapshot.conversationId
      ?? this.connectionContextService.getConversationId(connectionId);

    return createToolExecutionContext({
      selectedFunctionNames: this.selectedFunctions.get(connectionId) ?? [],
      userId,
      conversationId,
      workingContext: snapshot.state === "known"
        ? { messageIds: snapshot.messageIds }
        : undefined,
    });
  }

  private getCanonicalMessageId(value: unknown): string | undefined {
    if (!value || typeof value !== "object" || !("id" in value)) return undefined;
    const id = value.id;
    return typeof id === "string" && id.trim() ? id.trim() : undefined;
  }

  /**
   * Registers all event handlers with the dispatcher.
   */
  public register(): void {
    this.dispatcher.on("error", this.handleError.bind(this));
    this.dispatcher.on("session.created", this.handleSessionCreated.bind(this));
    this.dispatcher.on("session.updated", this.handleSessionUpdated.bind(this));
    this.dispatcher.on("conversation.created", this.handleConversationCreated.bind(this));
    this.dispatcher.on("input_audio_buffer.committed", this.handleInputAudioBufferCommitted.bind(this));
    this.dispatcher.on("input_audio_buffer.cleared", this.handleInputAudioBufferCleared.bind(this));
    this.dispatcher.on("input_audio_buffer.speech_started", this.handleInputAudioBufferSpeechStarted.bind(this));
    this.dispatcher.on("input_audio_buffer.speech_stopped", this.handleInputAudioBufferSpeechStopped.bind(this));
    this.dispatcher.on("conversation.item.added", this.handleConversationItemAdded.bind(this));
    this.dispatcher.on("conversation.item.input_audio_transcription.delta", this.handleConversationItemInputAudioTranscriptionDelta.bind(this));
    this.dispatcher.on("conversation.item.input_audio_transcription.completed", this.handleConversationItemInputAudioTranscriptionCompleted.bind(this));
    this.dispatcher.on("conversation.item.input_audio_transcription.failed", this.handleConversationItemInputAudioTranscriptionFailed.bind(this));
    this.dispatcher.on("conversation.item.truncated", this.handleConversationItemTruncated.bind(this));
    this.dispatcher.on("conversation.item.deleted", this.handleConversationItemDeleted.bind(this));
    this.dispatcher.on("response.created", this.handleResponseCreated.bind(this));
    this.dispatcher.on("response.done", this.handleResponseDone.bind(this));
    this.dispatcher.on("response.output_item.added", this.handleResponseOutputItemAdded.bind(this));
    this.dispatcher.on("response.output_item.done", this.handleResponseOutputItemDone.bind(this));
    this.dispatcher.on("response.content_part.added", this.handleResponseContentPartAdded.bind(this));
    this.dispatcher.on("response.content_part.done", this.handleResponseContentPartDone.bind(this));
    this.dispatcher.on("response.output_text.delta", this.handleResponseOutputTextDelta.bind(this));
    this.dispatcher.on("response.output_text.done", this.handleResponseOutputTextDone.bind(this));
    this.dispatcher.on("response.text.delta", this.handleResponseOutputTextDelta.bind(this));
    this.dispatcher.on("response.text.done", this.handleResponseOutputTextDone.bind(this));
    this.dispatcher.on("response.output_audio_transcript.delta", this.handleResponseOutputAudioTranscriptDelta.bind(this));
    this.dispatcher.on("response.output_audio_transcript.done", this.handleResponseOutputAudioTranscriptDone.bind(this));
    this.dispatcher.on("response.audio_transcript.delta", this.handleResponseOutputAudioTranscriptDelta.bind(this));
    this.dispatcher.on("response.audio_transcript.done", this.handleResponseOutputAudioTranscriptDone.bind(this));
    this.dispatcher.on("response.output_audio.delta", this.handleResponseOutputAudioDelta.bind(this));
    this.dispatcher.on("response.output_audio.done", this.handleResponseOutputAudioDone.bind(this));
    this.dispatcher.on("response.audio.delta", this.handleResponseOutputAudioDelta.bind(this));
    this.dispatcher.on("response.audio.done", this.handleResponseOutputAudioDone.bind(this));
    this.dispatcher.on("response.function_call_arguments.delta", this.handleResponseFunctionCallArgumentsDelta.bind(this));
    this.dispatcher.on("response.function_call_arguments.done", this.handleResponseFunctionCallArgumentsDone.bind(this));
    this.dispatcher.on("rate_limits.updated", this.handleRateLimitsUpdated.bind(this));
  }

  private getInternalAudioBlobId(responseId: string, conversationId: string): string {
    return crypto.createHash('sha256').update(`${conversationId}:${responseId}`).digest('hex');
  }

  private getOutputItemKey(connectionId: string, itemId: string): string {
    return `${connectionId}:${itemId}`;
  }

  private getResponseKey(connectionId: string, responseId: string): string {
    return `${connectionId}:${responseId}`;
  }

  private getAssistantTextOutputKey(connectionId: string, responseId: string, itemId: string): string {
    return `${connectionId}:${responseId}:${itemId}`;
  }

  private rememberOutputItem(connectionId: string, responseId: string, item: ConversationItem): void {
    this.outputItemsById.set(this.getOutputItemKey(connectionId, item.id), item);
    const responseKey = this.getResponseKey(connectionId, responseId);
    const itemIds = this.outputItemIdsByResponseKey.get(responseKey) ?? new Set<string>();
    itemIds.add(item.id);
    this.outputItemIdsByResponseKey.set(responseKey, itemIds);
  }

  private clearOutputItemsForResponse(connectionId: string, responseId: string, outputItems: ConversationItem[] = []): void {
    const responseKey = this.getResponseKey(connectionId, responseId);
    const itemIds = this.outputItemIdsByResponseKey.get(responseKey) ?? new Set<string>();
    outputItems.forEach(item => itemIds.add(item.id));
    itemIds.forEach(itemId => this.outputItemsById.delete(this.getOutputItemKey(connectionId, itemId)));
    this.outputItemIdsByResponseKey.delete(responseKey);
  }

  private isCommentaryOutputItem(connectionId: string, itemId: string): boolean {
    return this.displayContentBuilder.getOutputItemPhase(this.outputItemsById.get(this.getOutputItemKey(connectionId, itemId))) === 'commentary';
  }

  private bindPendingApprovalCueResponse(connectionId: string, responseId: string): void {
    if (!this.pendingApprovalCueConnections.has(connectionId)) {
      return;
    }

    this.pendingApprovalCueConnections.delete(connectionId);
    this.approvalCueResponseIdsByConnectionId.set(connectionId, responseId);
  }

  private clearApprovalCueResponse(connectionId: string, responseId: string): void {
    if (this.approvalCueResponseIdsByConnectionId.get(connectionId) === responseId) {
      this.clearPendingApprovalCueState(connectionId);
    }
  }

  private clearPendingApprovalCueState(connectionId: string): void {
    this.approvalCueResponseIdsByConnectionId.delete(connectionId);
    this.pendingApprovalCueConnections.delete(connectionId);
    this.pendingApprovalCueMessagesByConnectionId.delete(connectionId);
  }

  private isIntermediateDeltaOutput(
    event: ResponseOutputTextDeltaEvent | ResponseOutputAudioTranscriptDeltaEvent,
    connectionId: string,
  ): boolean {
    return this.isCommentaryOutputItem(connectionId, event.item_id);
  }

  private recordAssistantTextDelta(
    event: ResponseOutputTextDeltaEvent | ResponseOutputAudioTranscriptDeltaEvent,
    connectionId: string,
    contentType: PendingAssistantTextContentPart['contentType'],
  ): void {
    this.recordAssistantTextPart(event, connectionId, contentType, event.delta, 'append');
  }

  private recordAssistantTextDone(
    event: ResponseOutputTextDoneEvent | ResponseOutputAudioTranscriptDoneEvent,
    connectionId: string,
    contentType: PendingAssistantTextContentPart['contentType'],
  ): void {
    const text = 'text' in event ? event.text : event.transcript;
    this.recordAssistantTextPart(event, connectionId, contentType, text, 'replace');
  }

  private recordAssistantTextPart(
    event: ResponseOutputTextDeltaEvent | ResponseOutputAudioTranscriptDeltaEvent | ResponseOutputTextDoneEvent | ResponseOutputAudioTranscriptDoneEvent,
    connectionId: string,
    contentType: PendingAssistantTextContentPart['contentType'],
    text: string,
    mode: 'append' | 'replace',
  ): void {
    if (!text) {
      return;
    }

    const outputKey = this.getAssistantTextOutputKey(connectionId, event.response_id, event.item_id);
    const outputItem = this.outputItemsById.get(this.getOutputItemKey(connectionId, event.item_id));
    const pendingOutput = this.pendingAssistantTextOutputsByKey.get(outputKey) ?? {
      connectionId,
      responseId: event.response_id,
      itemId: event.item_id,
      outputIndex: event.output_index,
      phase: this.displayContentBuilder.getOutputItemPhase(outputItem),
      contentParts: new Map<number, PendingAssistantTextContentPart>(),
    };
    const existingPart = pendingOutput.contentParts.get(event.content_index);
    pendingOutput.contentParts.set(event.content_index, {
      contentIndex: event.content_index,
      outputIndex: event.output_index,
      contentType,
      text: mode === 'append' ? `${existingPart?.text ?? ''}${text}` : text,
    });
    pendingOutput.outputIndex = Math.min(pendingOutput.outputIndex, event.output_index);
    pendingOutput.phase = pendingOutput.phase ?? this.displayContentBuilder.getOutputItemPhase(outputItem);
    this.pendingAssistantTextOutputsByKey.set(outputKey, pendingOutput);
  }

  private getCompletedAssistantMessageOutputs(event: ResponseDoneEvent, connectionId: string): ConversationItem[] {
    const providerMessageOutputs = event.response.output.filter(
      item => item.type === "message" && item.role === "assistant" && item.status === "completed"
    );
    const providerMessageOutputIds = new Set(providerMessageOutputs.map(item => item.id));
    const synthesizedMessageOutputs = this.buildSynthesizedAssistantMessageOutputs(connectionId, event.response.id)
      .filter(item => !providerMessageOutputIds.has(item.id));

    return [...providerMessageOutputs, ...synthesizedMessageOutputs].sort((left, right) => (
      this.getOutputIndex(left) - this.getOutputIndex(right)
    ));
  }

  private buildSynthesizedAssistantMessageOutputs(connectionId: string, responseId: string): ConversationItem[] {
    const outputKeyPrefix = `${connectionId}:${responseId}:`;
    return [...this.pendingAssistantTextOutputsByKey.entries()]
      .filter(([outputKey, pendingOutput]) => outputKey.startsWith(outputKeyPrefix) && pendingOutput.contentParts.size > 0)
      .map(([, pendingOutput]) => this.buildSynthesizedAssistantMessageOutput(pendingOutput));
  }

  private buildSynthesizedAssistantMessageOutput(pendingOutput: PendingAssistantTextOutput): ConversationItem {
    const content = [...pendingOutput.contentParts.values()]
      .sort((left, right) => left.contentIndex - right.contentIndex)
      .filter(part => part.text.trim())
      .map(part => (
        part.contentType === 'audio'
          ? { type: 'output_audio', transcript: part.text }
          : { type: 'output_text', text: part.text }
      ));
    const outputItem = this.outputItemsById.get(this.getOutputItemKey(pendingOutput.connectionId, pendingOutput.itemId)) as (ConversationItem & { phase?: string }) | undefined;
    const phase = pendingOutput.phase ?? this.displayContentBuilder.getOutputItemPhase(outputItem);

    return {
      id: pendingOutput.itemId,
      object: "realtime.item",
      type: "message",
      status: "completed",
      role: "assistant",
      content,
      ...(phase ? { phase } : {}),
      outputIndex: pendingOutput.outputIndex,
    } as ConversationItem & { outputIndex: number; phase?: string };
  }

  private getOutputIndex(item: ConversationItem): number {
    const outputIndex = (item as { outputIndex?: unknown }).outputIndex;
    return typeof outputIndex === 'number' ? outputIndex : Number.MAX_SAFE_INTEGER;
  }

  private clearAssistantTextOutputsForResponse(connectionId: string, responseId: string): void {
    const outputKeyPrefix = `${connectionId}:${responseId}:`;
    for (const outputKey of this.pendingAssistantTextOutputsByKey.keys()) {
      if (outputKey.startsWith(outputKeyPrefix)) {
        this.pendingAssistantTextOutputsByKey.delete(outputKey);
      }
    }
  }

  private getTimelineContext(connectionId: string): { connectionId: string; conversationId?: string } {
    return {
      connectionId,
      conversationId: this.connectionContextService.getConversationId(connectionId),
    };
  }

  private getUserTimelineMetadata(
    connectionId: string,
    options?: { providerInputItemId?: string; providerPreviousItemId?: string | null; contentItemId?: string }
  ): RealtimeTimelineMetadata {
    return this.realtimeTimelineProjector.getUserItem({
      ...this.getTimelineContext(connectionId),
      providerItemId: options?.providerInputItemId,
      providerPreviousItemId: options?.providerPreviousItemId,
      contentItemId: options?.contentItemId,
    });
  }

  private emitUserTranscriptDelta(
    event: ConversationItemInputAudioTranscriptionDeltaEvent,
    connectionId: string,
    timelineMetadata: RealtimeTimelineMetadata
  ): void {
    this.emitCanonicalEntryCreated(connectionId, timelineMetadata);
    this.emitResponse({
      connectionId,
      data: {
        event: 'conversation.entry.delta',
        type: 'conversation.entry.delta',
        ...this.toClientTimelinePayload(timelineMetadata),
        contentType: 'text',
        delta: event.delta,
      },
    });
  }

  private emitUserTranscriptCompleted(
    transcript: string,
    connectionId: string,
    timelineMetadata: RealtimeTimelineMetadata
  ): void {
    this.emitCanonicalEntryCreated(connectionId, timelineMetadata);
    this.emitResponse({
      connectionId,
      data: {
        event: 'conversation.entry.content_item.updated',
        type: 'conversation.entry.content_item.updated',
        ...this.toClientTimelinePayload(timelineMetadata),
        contentItem: {
          type: 'text',
          text: transcript,
          ...(timelineMetadata.contentItemId ? { contentItemId: timelineMetadata.contentItemId } : {}),
        },
        status: 'completed',
      },
    });
  }

  private recordUserTranscriptDelta(connectionId: string, timelineMetadata: RealtimeTimelineMetadata, delta: string): void {
    const previous = this.pendingUserTranscriptsByTimelineItemId.get(timelineMetadata.itemId);
    this.pendingUserTranscriptsByTimelineItemId.set(timelineMetadata.itemId, {
      connectionId,
      timelineMetadata,
      text: `${previous?.text ?? ''}${delta}`,
    });
  }

  private recordUserTranscriptCompleted(connectionId: string, timelineMetadata: RealtimeTimelineMetadata, transcript: string): void {
    this.pendingUserTranscriptsByTimelineItemId.set(timelineMetadata.itemId, {
      connectionId,
      timelineMetadata,
      text: transcript,
    });
  }

  private async saveUserTranscriptMessage(
    connectionId: string,
    timelineMetadata: RealtimeTimelineMetadata,
    transcript: string,
  ): Promise<unknown | undefined> {
    const trimmedTranscript = transcript.trim();
    const sourceKey = this.getUserTranscriptSourceKey(timelineMetadata);
    if (!trimmedTranscript || this.savedUserTranscriptSourceKeys.has(sourceKey)) {
      return undefined;
    }

    const inFlightSave = this.savingUserTranscriptMessagesBySourceKey.get(sourceKey);
    if (inFlightSave) {
      await inFlightSave;
      return undefined;
    }

    const conversationId = this.connectionContextService.getConversationId(connectionId);
    const userId = this.connectionContextService.getUserId(connectionId);
    if (!conversationId) {
      return undefined;
    }

    this.realtimeWorkingContextRegistry.beginMessagePersistence(connectionId);
    const savePromise = Promise.resolve().then(() => this.messageAppService.saveMessage({
      conversationId,
      role: 'user',
      ...this.toMessageRealtimeMetadata(timelineMetadata),
      content: [{
        type: 'text',
        ...(timelineMetadata.contentItemId ? { contentItemId: timelineMetadata.contentItemId } : {}),
        text: trimmedTranscript,
      }]
    }, userId ?? 'N/A'));
    this.savingUserTranscriptMessagesBySourceKey.set(sourceKey, savePromise);

    try {
      const savedUserMessage = await savePromise;
      const savedMessageId = this.getCanonicalMessageId(savedUserMessage);
      if (savedMessageId) {
        this.realtimeWorkingContextRegistry.completeMessagePersistence(connectionId, savedMessageId);
        this.canonicalMessageIdsByProviderItemKey.set(
          this.getOutputItemKey(connectionId, timelineMetadata.itemId),
          savedMessageId,
        );
      } else {
        this.realtimeWorkingContextRegistry.markUnknown(connectionId);
      }
      this.savedUserTranscriptSourceKeys.add(sourceKey);
      this.pendingUserTranscriptsByTimelineItemId.delete(timelineMetadata.itemId);
      return savedUserMessage;
    } catch (error) {
      this.realtimeWorkingContextRegistry.markUnknown(connectionId);
      throw error;
    } finally {
      this.savingUserTranscriptMessagesBySourceKey.delete(sourceKey);
    }
  }

  private getUserTranscriptSourceKey(timelineMetadata: RealtimeTimelineMetadata): string {
    return JSON.stringify([
      timelineMetadata.sessionId,
      timelineMetadata.entryId ?? timelineMetadata.itemId,
    ]);
  }

  private async savePendingUserTranscriptForInteraction(
    connectionId: string,
    assistantTimelineMetadata: RealtimeTimelineMetadata,
  ): Promise<void> {
    const userItemId = assistantTimelineMetadata.turnUserItemId;
    if (!userItemId) {
      return;
    }

    const pendingTranscript = this.pendingUserTranscriptsByTimelineItemId.get(userItemId);
    if (!pendingTranscript) {
      return;
    }

    await this.saveUserTranscriptMessage(connectionId, pendingTranscript.timelineMetadata, pendingTranscript.text);
  }

  private emitCanonicalEntryCreated(connectionId: string, timelineMetadata: RealtimeTimelineMetadata): void {
    if (!timelineMetadata.entryId || timelineMetadata.visible === false) {
      return;
    }

    const emittedEntryKey = `${timelineMetadata.sessionId}:${timelineMetadata.entryId}`;
    if (this.emittedCanonicalEntryIds.has(emittedEntryKey)) {
      return;
    }

    this.emittedCanonicalEntryIds.add(emittedEntryKey);
    this.emitResponse({
      connectionId,
      data: {
        event: 'conversation.entry.created',
        type: 'conversation.entry.created',
        ...this.toClientEntryPayload(timelineMetadata),
        firstTimelineItemId: timelineMetadata.itemId,
      },
    });
  }

  private emitCanonicalMessageDelta(
    connectionId: string,
    timelineMetadata: RealtimeTimelineMetadata,
    delta: string,
    options?: { contentType?: string }
  ): void {
    if (!timelineMetadata.entryId || timelineMetadata.visible === false) {
      return;
    }

    this.emitCanonicalEntryCreated(connectionId, timelineMetadata);
    this.emitResponse({
      connectionId,
      data: {
        event: 'conversation.entry.delta',
        type: 'conversation.entry.delta',
        ...this.toClientTimelinePayload(timelineMetadata),
        ...(options?.contentType ? { contentType: options.contentType } : {}),
        delta,
      },
    });
  }

  private emitCanonicalContentItemUpdated(
    connectionId: string,
    timelineMetadata: RealtimeTimelineMetadata,
    contentItem: ContentItem,
    options?: { status?: string }
  ): void {
    if (!timelineMetadata.entryId || timelineMetadata.visible === false) {
      return;
    }

    this.emitCanonicalEntryCreated(connectionId, timelineMetadata);
    this.emitResponse({
      connectionId,
      data: {
        event: 'conversation.entry.content_item.updated',
        type: 'conversation.entry.content_item.updated',
        ...this.toClientTimelinePayload(timelineMetadata),
        contentItem,
        ...(options?.status ? { status: options.status } : {}),
      },
    });
  }

  private emitCanonicalMessageCompleted(
    connectionId: string,
    timelineMetadata: RealtimeTimelineMetadata,
    message: unknown
  ): void {
    if (!timelineMetadata.entryId || timelineMetadata.visible === false) {
      return;
    }

    this.emitCanonicalEntryCreated(connectionId, timelineMetadata);
    this.emitResponse({
      connectionId,
      data: {
        event: 'conversation.entry.completed',
        type: 'conversation.entry.completed',
        ...this.toClientTimelinePayload(timelineMetadata),
        entryStatus: 'completed',
        content: (message as { content?: unknown })?.content,
        lastTimelineItemId: timelineMetadata.itemId,
        message,
      },
    });
    this.realtimeTimelineProjector.markEntryCompleted(this.getTimelineContext(connectionId), timelineMetadata);
    this.emitResponse({
      connectionId,
      data: {
        event: 'conversation.message.persisted',
        type: 'conversation.message.persisted',
        ...this.toClientTimelinePayload(timelineMetadata),
        entryStatus: 'completed',
        message,
      },
    });
  }

  private emitCanonicalItemInterrupted(
    connectionId: string,
    timelineMetadata: RealtimeTimelineMetadata,
    closeReason: 'cancelled' | 'failed' | 'interrupted'
  ): void {
    this.emitResponse({
      connectionId,
      data: {
        event: 'conversation.entry.interrupted',
        type: 'conversation.entry.interrupted',
        sessionId: timelineMetadata.sessionId,
        conversationId: timelineMetadata.conversationId,
        turnId: timelineMetadata.turnId,
        entryId: timelineMetadata.entryId,
        entryStatus: closeReason,
        reason: closeReason,
      },
    });
  }

  private toMessageRealtimeMetadata(timelineMetadata: RealtimeTimelineMetadata): { realtime: MessageRealtimeMetadata } {
    return {
      realtime: {
        source: {
          sessionId: timelineMetadata.sessionId,
          turnId: timelineMetadata.turnId,
          entryId: timelineMetadata.entryId,
          timelineItemId: timelineMetadata.itemId,
          contentItemId: timelineMetadata.contentItemId,
        },
      },
    };
  }

  private toClientTimelinePayload(timelineMetadata: RealtimeTimelineMetadata): Record<string, unknown> {
    return {
      sessionId: timelineMetadata.sessionId,
      timelineItemId: timelineMetadata.itemId,
      previousItemId: timelineMetadata.previousItemId,
      providerItemId: timelineMetadata.providerItemId,
      providerPreviousItemId: timelineMetadata.providerPreviousItemId,
      role: timelineMetadata.role,
      turnId: timelineMetadata.turnId,
      entryId: timelineMetadata.entryId,
      entryRole: timelineMetadata.entryRole,
      entryStatus: timelineMetadata.entryStatus,
      entryIndex: timelineMetadata.entryIndex,
      previousEntryId: timelineMetadata.previousEntryId,
      kind: timelineMetadata.kind,
      status: timelineMetadata.status,
      contentItemId: timelineMetadata.contentItemId,
      providerResponseId: timelineMetadata.providerResponseId,
      providerOutputIndex: timelineMetadata.providerOutputIndex,
      receivedSequence: timelineMetadata.receivedSequence,
    };
  }

  private toClientEntryPayload(timelineMetadata: RealtimeTimelineMetadata): Record<string, unknown> {
    return {
      sessionId: timelineMetadata.sessionId,
      conversationId: timelineMetadata.conversationId,
      turnId: timelineMetadata.turnId,
      entryId: timelineMetadata.entryId,
      entryRole: timelineMetadata.entryRole,
      entryStatus: timelineMetadata.entryStatus,
      entryIndex: timelineMetadata.entryIndex,
      previousEntryId: timelineMetadata.previousEntryId,
    };
  }

  private getAssistantTimelineMetadata(
    connectionId: string,
    options?: { providerResponseId?: string; providerOutputItemId?: string; providerPreviousItemId?: string | null; providerOutputIndex?: number; contentItemId?: string; turnId?: string | null; turnUserItemId?: string | null; entryId?: string | null; visible?: boolean }
  ): RealtimeTimelineMetadata {
    return this.realtimeTimelineProjector.getAssistantItem({
      ...this.getTimelineContext(connectionId),
      providerResponseId: options?.providerResponseId,
      providerItemId: options?.providerOutputItemId,
      providerPreviousItemId: options?.providerPreviousItemId,
      providerOutputIndex: options?.providerOutputIndex,
      contentItemId: options?.contentItemId,
      turnId: options?.turnId,
      turnUserItemId: options?.turnUserItemId,
      entryId: options?.entryId,
      visible: options?.visible,
    });
  }

  private getToolTimelineMetadata(
    connectionId: string,
    options?: { providerResponseId?: string; providerOutputItemId?: string; providerPreviousItemId?: string | null; contentItemId?: string; turnId?: string | null; turnUserItemId?: string | null; entryId?: string | null; visible?: boolean }
  ): RealtimeTimelineMetadata {
    return this.realtimeTimelineProjector.getToolItem({
      ...this.getTimelineContext(connectionId),
      providerResponseId: options?.providerResponseId,
      providerItemId: options?.providerOutputItemId,
      providerPreviousItemId: options?.providerPreviousItemId,
      contentItemId: options?.contentItemId,
      turnId: options?.turnId,
      turnUserItemId: options?.turnUserItemId,
      entryId: options?.entryId,
      visible: options?.visible,
    });
  }

  private getProviderMessageText(item: ConversationItem): string {
    if (item.type !== 'message') {
      return '';
    }

    return item.content
      .map(contentPart => typeof contentPart.text === 'string' ? contentPart.text : '')
      .join('');
  }

  private consumePendingApprovalCueMessage(event: ConversationItemCreatedEvent, connectionId: string): boolean {
    if (!this.isPendingApprovalCueMessage(event, connectionId)) {
      return false;
    }

    this.pendingApprovalCueMessagesByConnectionId.delete(connectionId);
    return true;
  }

  private isPendingApprovalCueMessage(event: ConversationItemCreatedEvent, connectionId: string): boolean {
    const pendingMessage = this.pendingApprovalCueMessagesByConnectionId.get(connectionId);
    if (!pendingMessage || event.item.type !== 'message' || event.item.role !== 'user') {
      return false;
    }

    return this.getProviderMessageText(event.item) === pendingMessage;
  }

  private consumePendingHistoryReplayItem(event: ConversationItemCreatedEvent, connectionId: string): boolean {
    if (event.item.type !== 'message' || (event.item.role !== 'user' && event.item.role !== 'assistant')) {
      return false;
    }

    const pendingReplayItems = this.pendingHistoryReplayItemsByConnectionId.get(connectionId);
    if (!pendingReplayItems || pendingReplayItems.length === 0) {
      return false;
    }

    const itemText = this.getProviderMessageText(event.item);
    const replayItemIndex = pendingReplayItems.findIndex(replayItem => (
      replayItem.role === event.item.role
      && replayItem.text === itemText
    ));
    if (replayItemIndex === -1) {
      return false;
    }

    const nextReplayItems = [...pendingReplayItems];
    const [replayItem] = nextReplayItems.splice(replayItemIndex, 1);
    if (replayItem.messageId) {
      this.canonicalMessageIdsByProviderItemKey.set(
        this.getOutputItemKey(connectionId, event.item.id),
        replayItem.messageId,
      );
    }
    if (nextReplayItems.length === 0) {
      this.pendingHistoryReplayItemsByConnectionId.delete(connectionId);
    } else {
      this.pendingHistoryReplayItemsByConnectionId.set(connectionId, nextReplayItems);
    }
    return true;
  }

  private projectProviderConversationItem(event: ConversationItemCreatedEvent, connectionId: string): void {
    if (event.item.type === 'message' && event.item.role === 'user') {
      if (this.consumePendingHistoryReplayItem(event, connectionId)) {
        return;
      }

      const timelineMetadata = this.getUserTimelineMetadata(connectionId, {
        providerInputItemId: event.item.id,
        providerPreviousItemId: event.previous_item_id,
      });

      if (this.consumePendingApprovalCueMessage(event, connectionId)) {
        return;
      }

      this.emitCanonicalEntryCreated(connectionId, timelineMetadata);
      return;
    }

    if (event.item.type === 'message' && event.item.role === 'assistant') {
      if (this.consumePendingHistoryReplayItem(event, connectionId)) {
        return;
      }

      const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
        providerOutputItemId: event.item.id,
        providerPreviousItemId: event.previous_item_id,
      });

      this.emitCanonicalEntryCreated(connectionId, timelineMetadata);
      return;
    }

    if (event.item.type === 'function_call' || event.item.type === 'function_call_output') {
      const directToolOutputBinding = event.item.type === 'function_call_output' && event.item.call_id
        ? this.directToolOutputTurnBindingsByProviderCallId.get(this.getProviderCallBindingKey(connectionId, event.item.call_id))
        : undefined;
      const timelineMetadata = this.getToolTimelineMetadata(connectionId, {
        providerOutputItemId: event.item.id,
        providerPreviousItemId: event.previous_item_id,
        turnId: directToolOutputBinding?.turnId,
        turnUserItemId: directToolOutputBinding?.turnUserItemId,
        visible: event.item.type !== 'function_call_output',
      });

      this.emitCanonicalEntryCreated(connectionId, timelineMetadata);
      if (event.item.type === 'function_call_output' && event.item.call_id && directToolOutputBinding) {
        this.directToolOutputTurnBindingsByProviderCallId.delete(this.getProviderCallBindingKey(connectionId, event.item.call_id));
      }
    }
  }

  private emitIntermediateDelta(event: ResponseOutputTextDeltaEvent | ResponseOutputAudioTranscriptDeltaEvent, connectionId: string): void {
    if (!event.delta || !this.isIntermediateDeltaOutput(event, connectionId)) {
      return;
    }

    const contentItemId = this.displayContentBuilder.buildIntermediateContentItemId(event);
    const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
      providerResponseId: event.response_id,
      providerOutputItemId: event.item_id,
      contentItemId,
    });

    this.emitCanonicalMessageDelta(connectionId, timelineMetadata, event.delta, { contentType: 'intermediate_text' });
  }

  private emitTextDelta(event: ResponseOutputTextDeltaEvent | ResponseOutputAudioTranscriptDeltaEvent, connectionId: string): void {
    if (!event.delta || this.isIntermediateDeltaOutput(event, connectionId)) {
      return;
    }

    const contentItemId = this.displayContentBuilder.buildTextContentItemId(event);
    const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
      providerResponseId: event.response_id,
      providerOutputItemId: event.item_id,
      contentItemId,
    });

    this.emitCanonicalMessageDelta(connectionId, timelineMetadata, event.delta, { contentType: 'text' });
  }

  private emitIntermediateCompletedMessages(
    messageOutputs: ConversationItem[],
    responseId: string,
    connectionId: string,
  ): void {
    for (const messageOutput of messageOutputs) {
      for (const contentItem of this.displayContentBuilder.buildIntermediateContentItems([messageOutput], responseId)) {
        const contentItemId = 'contentItemId' in contentItem && typeof contentItem.contentItemId === 'string'
          ? contentItem.contentItemId
          : undefined;
        const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
          providerResponseId: responseId,
          providerOutputItemId: messageOutput.id,
          contentItemId,
        });
        this.emitCanonicalContentItemUpdated(connectionId, timelineMetadata, contentItem, { status: 'completed' });
      }
    }
  }

  private emitTextCompletedMessages(
    messageOutputs: ConversationItem[],
    responseId: string,
    connectionId: string,
  ): void {
    for (const messageOutput of messageOutputs) {
      for (const contentItem of this.displayContentBuilder.buildTextContentItems([messageOutput], responseId)) {
        const contentItemId = 'contentItemId' in contentItem && typeof contentItem.contentItemId === 'string'
          ? contentItem.contentItemId
          : undefined;
        const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
          providerResponseId: responseId,
          providerOutputItemId: messageOutput.id,
          contentItemId,
        });
        this.emitCanonicalContentItemUpdated(connectionId, timelineMetadata, contentItem, { status: 'completed' });
      }
    }
  }

  private upsertPendingDisplayContent(
    connectionId: string,
    responseId: string,
    contentItem: ContentItem,
    timelineMetadata: RealtimeTimelineMetadata,
  ): void {
    const pendingContent = [...(this.pendingDisplayContentByConnectionId.get(connectionId) ?? [])];
    const nextIdentity = this.displayContentBuilder.getContentItemIdentity(contentItem);
    const existingIndex = pendingContent.findIndex(item => (
      this.displayContentBuilder.getContentItemIdentity(item.contentItem) === nextIdentity
      && (item.entryId === timelineMetadata.entryId || item.turnId === timelineMetadata.turnId || item.responseId === responseId)
    ));
    const pendingItem: PendingDisplayContent = {
      responseId,
      turnId: timelineMetadata.turnId ?? null,
      entryId: timelineMetadata.entryId ?? null,
      contentItem,
    };

    if (existingIndex === -1) {
      pendingContent.push(pendingItem);
    } else {
      pendingContent[existingIndex] = pendingItem;
    }

    this.pendingDisplayContentByConnectionId.set(connectionId, pendingContent);
  }

  private consumePendingDisplayContent(
    connectionId: string,
    responseId: string,
    timelineMetadata: RealtimeTimelineMetadata,
  ): ContentItem[] {
    const pendingContent = this.pendingDisplayContentByConnectionId.get(connectionId) ?? [];
    const consumedContent: ContentItem[] = [];
    const remainingContent: PendingDisplayContent[] = [];

    for (const pendingItem of pendingContent) {
      const belongsToResponse = pendingItem.responseId === responseId
        || (timelineMetadata.entryId && pendingItem.entryId === timelineMetadata.entryId)
        || (timelineMetadata.turnId && pendingItem.turnId === timelineMetadata.turnId)
        || (!timelineMetadata.turnId && !pendingItem.turnId);
      if (!belongsToResponse) {
        remainingContent.push(pendingItem);
        continue;
      }

      if (!this.shouldSkipPendingDisplayContentForSave(connectionId, pendingItem.contentItem)) {
        consumedContent.push(pendingItem.contentItem);
      }
    }

    if (remainingContent.length === 0) {
      this.pendingDisplayContentByConnectionId.delete(connectionId);
    } else {
      this.pendingDisplayContentByConnectionId.set(connectionId, remainingContent);
    }

    return consumedContent;
  }

  private shouldSkipPendingDisplayContentForSave(connectionId: string, contentItem: ContentItem): boolean {
    if (contentItem.type === 'tool_invocation' && this.isApprovalDecisionToolCall(contentItem.functionName)) {
      return true;
    }

    const identity = this.displayContentBuilder.getContentItemIdentity(contentItem);
    return Boolean(identity && this.persistedDisplayContentOwnersByConnectionId.get(connectionId)?.has(identity));
  }

  private recordPersistedDisplayContentOwners(
    connectionId: string,
    messageId: string | undefined,
    content: ContentItem[],
    userId: string,
    conversationId?: string | null,
  ): void {
    if (!messageId) {
      return;
    }

    const owners = this.persistedDisplayContentOwnersByConnectionId.get(connectionId) ?? new Map<string, PersistedDisplayContentOwner>();
    for (const contentItem of content) {
      const identity = this.displayContentBuilder.getContentItemIdentity(contentItem);
      if (identity) {
        owners.set(identity, { messageId, content: [...content], userId, conversationId });
      }
    }

    this.persistedDisplayContentOwnersByConnectionId.set(connectionId, owners);
  }

  private async updatePersistedDisplayContent(connectionId: string, contentItem: ContentItem): Promise<void> {
    const identity = this.displayContentBuilder.getContentItemIdentity(contentItem);
    if (!identity) {
      return;
    }

    const owners = this.persistedDisplayContentOwnersByConnectionId.get(connectionId);
    if (!owners) {
      return;
    }

    const owner = owners.get(identity);
    if (!owner) {
      return;
    }

    const updatedContent = owner.content.map(existingItem => (
      this.displayContentBuilder.getContentItemIdentity(existingItem) === identity ? contentItem : existingItem
    ));
    for (const persistedOwner of owners.values()) {
      if (persistedOwner.messageId === owner.messageId) {
        persistedOwner.content = updatedContent;
      }
    }
    await this.messageAppService.updateMessageContent(owner.messageId, updatedContent, owner.userId, owner.conversationId);
  }

  private emitToolInvocationUpdated(
    toolInvocation: ToolInvocationContentItem,
    connectionId: string,
    options: { providerResponseId: string; providerOutputItemId: string }
  ): RealtimeTimelineMetadata {
    const timelineMetadata = this.getToolTimelineMetadata(connectionId, {
      providerResponseId: options.providerResponseId,
      providerOutputItemId: options.providerOutputItemId,
      contentItemId: toolInvocation.contentItemId,
    });
    this.emitCanonicalContentItemUpdated(connectionId, timelineMetadata, toolInvocation, { status: toolInvocation.status });
    return timelineMetadata;
  }

  private toToolFailureResult(toolName: string, error: unknown): Record<string, unknown> {
    if (error instanceof ToolExecutionFailure)
      return { ...toModelVisibleToolFailure(error) };

    const message = error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Tool execution failed.';

    return {
      ok: false,
      error: {
        toolName,
        message,
      },
    };
  }

  private toJsonValue(value: unknown): RunApprovalJsonValue {
    if (typeof value === 'string') {
      try {
        return this.toJsonValue(JSON.parse(value));
      } catch {
        return value;
      }
    }

    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
      return value;
    }

    if (Array.isArray(value)) {
      return value.map(item => this.toJsonValue(item));
    }

    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, nested]) => [key, this.toJsonValue(nested)])
      );
    }

    return null;
  }

  private buildApprovalSummary(functionName: string): string {
    const policy = this.toolRegistry.getApprovalPolicyForFunction(functionName);
    return policy?.summary?.trim() || `Approve ${functionName}`;
  }

  private buildRealtimeApprovalCheckpoint(params: {
    connectionId: string;
    userId: string;
    conversationId?: string | null;
    responseId: string;
    providerOutputItemId: string;
    providerToolCallId: string;
    functionName: string;
    rawArguments: string;
    startedToolInvocation: ToolInvocationContentItem;
    timelineMetadata: RealtimeTimelineMetadata;
  }): RealtimeApprovalCheckpoint {
    const toolArguments = this.toJsonValue(params.rawArguments);
    const policy = this.toolRegistry.getApprovalPolicyForFunction(params.functionName);
    const summary = this.buildApprovalSummary(params.functionName);
    const displayArguments: ToolArgumentDisplay | undefined = params.startedToolInvocation.displayArguments
      ? {
          value: this.toJsonValue(params.startedToolInvocation.displayArguments.value),
          redactions: params.startedToolInvocation.displayArguments.redactions ?? [],
          collapsed: params.startedToolInvocation.displayArguments.collapsed ?? [],
        } as ToolArgumentDisplay
      : undefined;
    const pendingApproval = createNativePendingApproval(
      params.providerToolCallId, params.functionName, toolArguments, summary, policy?.approvalCategory, displayArguments,
    );
    const { approvalRequestId, checkpointId } = pendingApproval;
    const contentItem = this.displayContentBuilder.buildRealtimeToolInvocationContentItem({
      responseId: params.responseId,
      providerOutputItemId: params.providerOutputItemId,
      providerToolCallId: params.providerToolCallId,
      functionName: params.functionName,
      rawArguments: params.rawArguments,
      status: 'requires_approval',
      pendingApproval,
    });

    return {
      approvalRequestId,
      checkpointId,
      connectionId: params.connectionId,
      userId: params.userId,
      conversationId: params.conversationId,
      toolExecutionContext: this.getToolExecutionContext(params.connectionId),
      responseId: params.responseId,
      providerOutputItemId: params.providerOutputItemId,
      providerToolCallId: params.providerToolCallId,
      turnId: params.timelineMetadata.turnId ?? null,
      turnUserItemId: params.timelineMetadata.turnUserItemId ?? null,
      functionName: params.functionName,
      rawArguments: params.rawArguments,
      pendingApproval,
      contentItem,
      status: 'pending',
    };
  }

  private emitApprovalCheckpointUpdate(checkpoint: RealtimeApprovalCheckpoint, status: ToolInvocationContentItem['status'], rawResult?: unknown): ToolInvocationContentItem {
    const contentItem = this.displayContentBuilder.buildRealtimeToolInvocationContentItem({
      responseId: checkpoint.responseId,
      providerOutputItemId: checkpoint.providerOutputItemId,
      providerToolCallId: checkpoint.providerToolCallId,
      functionName: checkpoint.functionName,
      rawArguments: checkpoint.rawArguments,
      rawResult,
      status,
      pendingApproval: status === 'requires_approval' ? checkpoint.pendingApproval : undefined,
    });

    const timelineMetadata = this.emitToolInvocationUpdated(contentItem, checkpoint.connectionId, {
      providerResponseId: checkpoint.responseId,
      providerOutputItemId: checkpoint.providerOutputItemId,
    });
    this.upsertPendingDisplayContent(checkpoint.connectionId, checkpoint.responseId, contentItem, timelineMetadata);
    return contentItem;
  }

  private async executeApprovedRealtimeCheckpoint(checkpoint: RealtimeApprovalCheckpoint): Promise<{ status: 'completed' | 'failed'; output: unknown }> {
    checkpoint.status = 'executing';
    this.emitApprovalCheckpointUpdate(checkpoint, 'executing');

    try {
      const output = await this.toolExecutor.execute({
        toolName: checkpoint.functionName,
        toolArguments: checkpoint.rawArguments,
        context: checkpoint.functionName === trackingControl && checkpoint.decisionIntent
          ? approvedTrackingContext(checkpoint.toolExecutionContext, checkpoint.pendingApproval, {
              ...checkpoint.decisionIntent, conversationId: this.connectionContextService.getConversationId(checkpoint.connectionId),
            })
          : checkpoint.toolExecutionContext,
        providerToolCallId: checkpoint.providerToolCallId,
      });
      checkpoint.status = 'completed';
      const completedContentItem = this.emitApprovalCheckpointUpdate(checkpoint, 'completed', output);
      await this.updatePersistedDisplayContent(checkpoint.connectionId, completedContentItem);
      return { status: 'completed', output };
    } catch (error) {
      const output = this.toToolFailureResult(checkpoint.functionName, error);
      checkpoint.status = 'failed';
      const failedContentItem = this.emitApprovalCheckpointUpdate(checkpoint, 'failed', output);
      await this.updatePersistedDisplayContent(checkpoint.connectionId, failedContentItem);
      return { status: 'failed', output };
    }
  }

  private async resolveRealtimeApproval(
    connectionId: string,
    input: RealtimeToolApprovalDecisionInput
  ): Promise<RealtimeApprovalDecisionResult> {
    return this.nativeApprovals.resolve(connectionId, input, checkpoint => this.resolvePendingRealtimeApproval(checkpoint, input));
  }

  private async submitDirectToolApprovalDecision(
    connectionId: string,
    input: RealtimeToolApprovalDecisionInput,
    checkpoint: RealtimeApprovalCheckpoint,
  ): Promise<void> {
    const resolution = await this.resolveRealtimeApproval(connectionId, input);
    if (resolution.shouldContinueProvider) {
      this.directToolOutputTurnBindingsByProviderCallId.set(
        this.getProviderCallBindingKey(connectionId, checkpoint.providerToolCallId),
        {
          turnId: checkpoint.turnId,
          turnUserItemId: checkpoint.turnUserItemId,
        },
      );
      this.webSocketService.sendMessage(connectionId, {
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: checkpoint.providerToolCallId,
          output: JSON.stringify(resolution.output),
        },
      });

      this.requestProviderResponseContinuation(connectionId, {
        responseId: checkpoint.responseId,
        reason: 'tool_outputs_ready',
      });
    }
  }

  private async recordRealtimeApprovalDecisionIntent(
    connectionId: string,
    input: RealtimeToolApprovalDecisionInput
  ): Promise<RealtimeApprovalDecisionIntentResult> {
    const resolvedApproval = this.nativeApprovals.resolved(connectionId, input);
    if (resolvedApproval && resolvedApproval.connectionId === connectionId && resolvedApproval.userId === input.userId) {
      return {
        alreadyResolved: true,
        alreadyRecorded: true,
      };
    }

    const checkpoint = this.nativeApprovals.get(input.approvalRequestId);
    if (!checkpoint || checkpoint.connectionId !== connectionId || checkpoint.userId !== input.userId) {
      throw new Error('Realtime approval request not found');
    }

    if (checkpoint.status !== 'pending') {
      throw new Error(`Realtime approval request is already ${checkpoint.status}`);
    }

    if (checkpoint.decisionIntent) {
      if (checkpoint.decisionIntent.decision !== input.decision) {
        throw new Error(`Realtime approval request already has a ${checkpoint.decisionIntent.decision} decision`);
      }

      return {
        checkpoint,
        alreadyResolved: false,
        alreadyRecorded: checkpoint.decisionIntent.providerCueSent,
      };
    }

    checkpoint.decisionIntent = {
      decision: input.decision,
      source: input.source ?? 'ui',
      userId: input.userId,
      decidedAt: new Date().toISOString(),
      providerCueSent: false,
    };

    return {
      checkpoint,
      alreadyResolved: false,
      alreadyRecorded: false,
    };
  }

  private async resolvePendingRealtimeApproval(
    checkpoint: RealtimeApprovalCheckpoint,
    input: RealtimeToolApprovalDecisionInput
  ) {
    if (checkpoint.status !== 'pending') {
      throw new Error(`Realtime approval request is already ${checkpoint.status}`);
    }

    if (checkpoint.functionName === trackingControl &&
        (checkpoint.decisionIntent?.source !== 'ui' || input.conversationId !== checkpoint.conversationId)) {
      throw new Error('Confirm this tracking request in the app.');
    }

    if (checkpoint.decisionIntent && checkpoint.decisionIntent.decision !== input.decision) {
      throw new Error(`Realtime approval request was already ${checkpoint.decisionIntent.decision === 'approve' ? 'approved' : 'denied'} by ${checkpoint.decisionIntent.source}`);
    }

    if (input.decision === 'reject') {
      checkpoint.status = 'rejected';
      const output = {
        ok: false,
        status: 'rejected',
        approvalRequestId: checkpoint.approvalRequestId,
        message: `User rejected ${checkpoint.functionName}.`,
      };
      const rejectedContentItem = this.emitApprovalCheckpointUpdate(checkpoint, 'rejected', output);
      await this.updatePersistedDisplayContent(checkpoint.connectionId, rejectedContentItem);
      return { functionName: checkpoint.functionName, status: 'rejected' as const, output };
    }

    this.emitApprovalCheckpointUpdate(checkpoint, 'approved');
    const execution = await this.executeApprovedRealtimeCheckpoint(checkpoint);
    return { functionName: checkpoint.functionName, ...execution };
  }

  private isApprovalDecisionToolCall(toolName: string): boolean {
    return toolName === 'submit_tool_approval_decision';
  }

  private parseApprovalDecisionArguments(rawArguments: string): { approvalRequestId: string; decision: 'approve' | 'reject' } {
    const parsed = JSON.parse(rawArguments) as { approvalRequestId?: unknown; decision?: unknown };
    const approvalRequestId = typeof parsed.approvalRequestId === 'string' ? parsed.approvalRequestId.trim() : '';
    const decision = parsed.decision === 'approved' || parsed.decision === 'approve'
      ? 'approve'
      : parsed.decision === 'denied' || parsed.decision === 'reject' || parsed.decision === 'rejected'
        ? 'reject'
        : null;

    if (!approvalRequestId || !decision) {
      throw new Error('Approval decision tool call requires approvalRequestId and decision');
    }

    return { approvalRequestId, decision };
  }

  /**
   * Handler for the 'error' event.
   */
  private async handleError(event: ErrorEvent, connectionId: string): Promise<void> {
    this.loggerService.error(
      `OpenAI Realtime Error Event for connection ID: ${connectionId} [${event.error.code}]: ${event.error.message}`
    );
    
    // Emit an 'error' event back to the service
    this.emitError({ error: event.error, connectionId: connectionId });
    this.clearPendingApprovalCueState(connectionId);
  }

  /**
   * Handler for the 'session.created' event.
   */
  private async handleSessionCreated(event: SessionCreatedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Session created with ID: ${event.session.id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'session.updated' event.
   */
  private async handleSessionUpdated(event: SessionUpdatedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Session updated with ID: ${event.session.id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'conversation.created' event.
   */
  private async handleConversationCreated(event: ConversationCreatedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Conversation created with ID: ${event.conversation.id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'input_audio_buffer.committed' event.
   */
  private async handleInputAudioBufferCommitted(event: InputAudioBufferCommittedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Input audio buffer committed for session ID: ${event.event_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'input_audio_buffer.cleared' event.
   */
  private async handleInputAudioBufferCleared(event: InputAudioBufferClearedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Input audio buffer cleared for session ID: ${event.event_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'input_audio_buffer.speech_started' event.
   */
  private async handleInputAudioBufferSpeechStarted(event: InputAudioBufferSpeechStartedEvent, connectionId: string): Promise<void> {
    const playback = this.responsePlayback.get(connectionId);
    if (playback) {
      for (const id of playback.keys()) playback.set(id, false);
    }
    // A late playback acknowledgment from a previous turn cannot restart it.
    for (const [id, pending] of this.pendingClientPlaybackContinuationsById) {
      if (pending.connectionId === connectionId) this.pendingClientPlaybackContinuationsById.delete(id);
    }
    this.loggerService.debug(`Speech started in input audio buffer for session ID: ${event.event_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'input_audio_buffer.speech_stopped' event.
   */
  private async handleInputAudioBufferSpeechStopped(event: InputAudioBufferSpeechStoppedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Speech stopped in input audio buffer for session ID: ${event.event_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'conversation.item.added' event.
   */
  private async handleConversationItemAdded(event: ConversationItemCreatedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Conversation item added with ID: ${event.item.id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
    this.projectProviderConversationItem(event, connectionId);
  }

  /**
   * Handler for the 'conversation.item.input_audio_transcription.delta' event.
   */
  private async handleConversationItemInputAudioTranscriptionDelta(event: ConversationItemInputAudioTranscriptionDeltaEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Input audio transcription delta received for item ID: ${event.item_id} & request ID: ${connectionId}`);
    const timelineMetadata = this.getUserTimelineMetadata(connectionId, {
      providerInputItemId: event.item_id,
    });

    this.recordUserTranscriptDelta(connectionId, timelineMetadata, event.delta);

    this.emitResponse({ connectionId: connectionId, data: { ...event, ...this.toClientTimelinePayload(timelineMetadata) } });
    this.emitUserTranscriptDelta(event, connectionId, timelineMetadata);
  }

  /**
   * Handler for the 'conversation.item.input_audio_transcription.completed' event.
   */
  private async handleConversationItemInputAudioTranscriptionCompleted(event: ConversationItemInputAudioTranscriptionCompletedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Input audio transcription completed for item ID: ${event.item_id} & request ID: ${connectionId}`);
    const timelineMetadata = this.getUserTimelineMetadata(connectionId, {
      providerInputItemId: event.item_id,
    });

    const pendingTranscript = this.pendingUserTranscriptsByTimelineItemId.get(timelineMetadata.itemId);
    const transcript = typeof event.transcript === 'string' && event.transcript.trim()
      ? event.transcript.trim()
      : pendingTranscript?.text.trim() ?? '';
    if (!transcript) {
      this.loggerService.warn(`Empty realtime transcript completed for item ${event.item_id}; discarding pending utterance.`);
      this.emitResponse({ connectionId: connectionId, data: { ...event, ...this.toClientTimelinePayload(timelineMetadata) } });
      return;
    }

    this.recordUserTranscriptCompleted(connectionId, timelineMetadata, transcript);

    this.emitResponse({ connectionId: connectionId, data: { ...event, ...this.toClientTimelinePayload(timelineMetadata) } });
    this.emitUserTranscriptCompleted(transcript, connectionId, timelineMetadata);

    const savedUserMessage = await this.saveUserTranscriptMessage(connectionId, timelineMetadata, transcript);
    const conversationId = this.connectionContextService.getConversationId(connectionId);
    if (conversationId && timelineMetadata.entryId) {
      await this.realtimeWorkingContextRegistry.captureFinalSpeech(connectionId, conversationId,
        { sessionId:timelineMetadata.sessionId, entryId:timelineMetadata.entryId, text:transcript });
    }
    if (savedUserMessage) {
      this.emitCanonicalMessageCompleted(connectionId, timelineMetadata, savedUserMessage);
    }
  }

  /**
   * Handler for the 'conversation.item.input_audio_transcription.failed' event.
   */
  private async handleConversationItemInputAudioTranscriptionFailed(event: ConversationItemInputAudioTranscriptionFailedEvent, connectionId: string): Promise<void> {
    this.loggerService.error(`Input audio transcription failed for item ID: ${event.item_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'conversation.item.truncated' event.
   */
  private async handleConversationItemTruncated(event: ConversationItemTruncatedEvent, connectionId: string): Promise<void> {
    this.loggerService.warn(`Conversation item truncated with ID: ${event.item_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'conversation.item.deleted' event.
   */
  private async handleConversationItemDeleted(event: ConversationItemDeletedEvent, connectionId: string): Promise<void> {
    this.loggerService.info(`Conversation item deleted with ID: ${event.item_id} & request ID: ${connectionId}`);
    const providerItemKey = this.getOutputItemKey(connectionId, event.item_id);
    const canonicalMessageId = this.canonicalMessageIdsByProviderItemKey.get(providerItemKey);
    if (canonicalMessageId) {
      this.realtimeWorkingContextRegistry.removeMessage(connectionId, canonicalMessageId);
      this.canonicalMessageIdsByProviderItemKey.delete(providerItemKey);
    }
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  // Some compatible providers send an audio delta before response.created.
  // Remember that response too, without linking anonymous legacy frames to it.
  private observePlayback(connectionId: string, responseId: string): boolean {
    if (!responseId) return true;
    const playback = this.responsePlayback.get(connectionId) ?? new Map<string, boolean>();
    if (playback.has(responseId)) return playback.get(responseId) === true;
    playback.set(responseId, true);
    this.responsePlayback.set(connectionId, playback);
    return true;
  }

  private async handleResponseCreated(event: ResponseCreatedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Response created with ID: ${event.response.id} & request ID: ${connectionId}`);
    this.observePlayback(connectionId, event.response.id);
    this.bindPendingApprovalCueResponse(connectionId, event.response.id);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'response.done' event.
   */
  private async handleResponseDone(event: ResponseDoneEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Azure OpenAI Realtime WebSocket finished response for request ID: ${connectionId}`);

    // Keep completed output metadata available so transcript/text deltas can be classified as commentary display content.
    event.response.output.forEach(item => this.rememberOutputItem(connectionId, event.response.id, item));

    // Emit a 'response' event back to the service
    this.emitResponse({ connectionId: connectionId, data: event });

    if (event.response.status !== 'completed') {
      this.responsePlayback.get(connectionId)?.delete(event.response.id);
      const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
        providerResponseId: event.response.id,
      });
      const closeReason = event.response.status === 'failed' ? 'failed' : 'cancelled';
      this.realtimeTimelineProjector.markInterrupted(this.getTimelineContext(connectionId));
      this.emitCanonicalItemInterrupted(connectionId, timelineMetadata, closeReason);
      this.clearOutputItemsForResponse(connectionId, event.response.id, event.response.output);
      this.clearAssistantTextOutputsForResponse(connectionId, event.response.id);
      this.clearApprovalCueResponse(connectionId, event.response.id);
      await this.audioArchive.abortResponse(connectionId, event.response.id);
      return;
    }

    this.observePlayback(connectionId, event.response.id);
    const hasCompletedFunctionCalls = event.response.output.some(
      item => item.type === "function_call" && item.status === "completed"
    );
    const completedAssistantMessageOutputs = this.getCompletedAssistantMessageOutputs(event, connectionId);

    this.emitIntermediateCompletedMessages(completedAssistantMessageOutputs, event.response.id, connectionId);
    if (hasCompletedFunctionCalls) {
      this.emitTextCompletedMessages(completedAssistantMessageOutputs, event.response.id, connectionId);
    }

    try {
      for (const messageOutput of completedAssistantMessageOutputs) {
        const messageOutputIntermediateContentItems = this.displayContentBuilder.buildIntermediateContentItems(
          [messageOutput],
          event.response.id,
        );
        for (const contentItem of messageOutputIntermediateContentItems) {
          const contentItemId = 'contentItemId' in contentItem && typeof contentItem.contentItemId === 'string'
            ? contentItem.contentItemId
            : undefined;
          const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
            providerResponseId: event.response.id,
            providerOutputItemId: messageOutput.id,
            contentItemId,
          });
          this.upsertPendingDisplayContent(connectionId, event.response.id, contentItem, timelineMetadata);
        }

        if (hasCompletedFunctionCalls) {
          const messageOutputTextContentItems = this.displayContentBuilder.buildTextContentItems(
            [messageOutput],
            event.response.id,
          );
          for (const contentItem of messageOutputTextContentItems) {
            const contentItemId = 'contentItemId' in contentItem && typeof contentItem.contentItemId === 'string'
              ? contentItem.contentItemId
              : undefined;
            const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
              providerResponseId: event.response.id,
              providerOutputItemId: messageOutput.id,
              contentItemId,
            });
            this.upsertPendingDisplayContent(connectionId, event.response.id, contentItem, timelineMetadata);
          }
        }
      }

      if (!hasCompletedFunctionCalls) {
        await this.saveAssistantMessageOutputs(event, connectionId, completedAssistantMessageOutputs);
      }

      await this.executeCompletedFunctionCalls(event, connectionId);
    } finally {
      this.responsePlayback.get(connectionId)?.delete(event.response.id);
      await this.audioArchive.abortResponse(connectionId, event.response.id);
      this.clearOutputItemsForResponse(connectionId, event.response.id, event.response.output);
      this.clearAssistantTextOutputsForResponse(connectionId, event.response.id);
      this.clearApprovalCueResponse(connectionId, event.response.id);
    }
  }

  private async executeCompletedFunctionCalls(event: ResponseDoneEvent, connectionId: string): Promise<void> {
    const functionCallItems = event.response.output.filter(
      item => item.type === "function_call" && item.status === "completed"
    );

    if (functionCallItems.length === 0) {
      return;
    }

    const userId = this.connectionContextService.getUserId(connectionId);
    let completedFunctionCallCount = 0;
    let waitingForTrackingDecision = false;

    for (const functionCallItem of functionCallItems) {
      this.loggerService.debug("Realtime function call received.");

      const toolName = functionCallItem.name;

      if (!toolName) {
        this.loggerService.error("No tool name found in realtime function call.");
        continue;
      }

      if (!functionCallItem.call_id) {
        this.loggerService.error("No call ID found in realtime function call.");
        continue;
      }

      // Reject unavailable calls before creating an approval card or rendering
      // their arguments. A cleared connection has no remaining tool selection.
      if (!this.selectedFunctions.get(connectionId)?.includes(toolName)) {
        this.webSocketService.sendMessage(connectionId, {
          type: 'conversation.item.create',
          item: {
            type: 'function_call_output',
            call_id: functionCallItem.call_id,
            output: JSON.stringify({ error: 'This tool is unavailable in this call.' }),
          },
        });
        completedFunctionCallCount += 1;
        continue;
      }

      const startedToolInvocation = this.displayContentBuilder.buildRealtimeToolInvocationContentItem({
        responseId: event.response.id,
        providerOutputItemId: functionCallItem.id,
        providerToolCallId: functionCallItem.call_id,
        functionName: toolName,
        rawArguments: functionCallItem.arguments,
        status: 'started',
      });
      const startedToolTimelineMetadata = this.emitToolInvocationUpdated(startedToolInvocation, connectionId, {
        providerResponseId: event.response.id,
        providerOutputItemId: functionCallItem.id,
      });
      this.upsertPendingDisplayContent(connectionId, event.response.id, startedToolInvocation, startedToolTimelineMetadata);

      if (this.isApprovalDecisionToolCall(toolName)) {
        let decisionToolResponse: unknown;
        let decisionToolStatus: ToolInvocationContentItem['status'] = 'completed';

        try {
          const decision = this.parseApprovalDecisionArguments(functionCallItem.arguments ?? '{}');

          const resolution = await this.resolveRealtimeApproval(connectionId, {
            approvalRequestId: decision.approvalRequestId,
            decision: decision.decision,
            userId: userId,
            conversationId: this.connectionContextService.getConversationId(connectionId) ?? null,
            source: 'model',
          });

          decisionToolResponse = {
            ok: resolution.status === 'completed' || resolution.status === 'rejected',
            status: resolution.status,
            toolName: resolution.functionName,
            result: resolution.output,
          };

          if (resolution.shouldContinueProvider) {
            completedFunctionCallCount += 1;
          }
        } catch (error) {
          decisionToolStatus = 'failed';
          decisionToolResponse = this.toToolFailureResult(toolName, error);
          this.loggerService.error(`Realtime approval decision failed: ${error instanceof Error ? error.message : String(error)}`);
          completedFunctionCallCount += 1;
        }

        const finishedDecisionInvocation = this.displayContentBuilder.buildRealtimeToolInvocationContentItem({
          responseId: event.response.id,
          providerOutputItemId: functionCallItem.id,
          providerToolCallId: functionCallItem.call_id,
          functionName: toolName,
          rawArguments: functionCallItem.arguments,
          rawResult: decisionToolResponse,
          status: decisionToolStatus,
        });
        const finishedDecisionTimelineMetadata = this.emitToolInvocationUpdated(finishedDecisionInvocation, connectionId, {
          providerResponseId: event.response.id,
          providerOutputItemId: functionCallItem.id,
        });
        this.upsertPendingDisplayContent(
          connectionId,
          event.response.id,
          finishedDecisionInvocation,
          finishedDecisionTimelineMetadata
        );

        this.webSocketService.sendMessage(connectionId, {
          type: 'conversation.item.create',
          item: {
            type: 'function_call_output',
            call_id: functionCallItem.call_id,
            output: JSON.stringify(decisionToolResponse),
          },
        });
        continue;
      }

      const approvalPolicy = this.toolRegistry.getApprovalPolicyForFunction(toolName);

      if (approvalPolicy && approvalPolicy.mode !== 'allow') {
        const checkpoint = this.buildRealtimeApprovalCheckpoint({
          connectionId,
          userId,
          conversationId: this.connectionContextService.getConversationId(connectionId) ?? null,
          responseId: event.response.id,
          providerOutputItemId: functionCallItem.id,
          providerToolCallId: functionCallItem.call_id,
          functionName: toolName,
          rawArguments: functionCallItem.arguments ?? '{}',
          startedToolInvocation,
          timelineMetadata: startedToolTimelineMetadata,
        });

        this.nativeApprovals.add(checkpoint);
        const checkpointTimelineMetadata = this.emitToolInvocationUpdated(checkpoint.contentItem, connectionId, {
          providerResponseId: event.response.id,
          providerOutputItemId: functionCallItem.id,
        });
        this.upsertPendingDisplayContent(connectionId, event.response.id, checkpoint.contentItem, checkpointTimelineMetadata);

        // Native tracking has exactly one answer to the original tool call. A second
        // provider turn asking for approval can race the authenticated UI decision.
        if (toolName === trackingControl) {
          waitingForTrackingDecision = true;
          continue;
        }

        this.webSocketService.sendMessage(connectionId, {
          type: 'conversation.item.create',
          item: {
            type: 'function_call_output',
            call_id: functionCallItem.call_id,
            output: JSON.stringify({
              status: 'approval_required',
              approvalRequestId: checkpoint.approvalRequestId,
              summary: checkpoint.pendingApproval.summary,
              instruction: 'Ask the user whether to approve or deny this action. If the user decides, call submit_tool_approval_decision with only approvalRequestId and decision.',
            }),
          },
        });
        completedFunctionCallCount += 1;
        continue;
      }

      let toolResponse: unknown;
      let toolInvocationStatus: ToolInvocationContentItem['status'] = 'completed';

      try {
        toolResponse = await this.toolExecutor.execute({
          toolName: toolName,
          toolArguments: functionCallItem.arguments,
          context: this.getToolExecutionContext(connectionId),
          providerToolCallId: functionCallItem.call_id,
        });
      } catch (error) {
        toolInvocationStatus = 'failed';
        toolResponse = this.toToolFailureResult(toolName, error);
        this.loggerService.error("Realtime tool execution failed.");
      }

      const finishedToolInvocation = this.displayContentBuilder.buildRealtimeToolInvocationContentItem({
        responseId: event.response.id,
        providerOutputItemId: functionCallItem.id,
        providerToolCallId: functionCallItem.call_id,
        functionName: toolName,
        rawArguments: functionCallItem.arguments,
        rawResult: toolResponse,
        status: toolInvocationStatus,
      });
      const finishedToolTimelineMetadata = this.emitToolInvocationUpdated(finishedToolInvocation, connectionId, {
        providerResponseId: event.response.id,
        providerOutputItemId: functionCallItem.id,
      });
      this.upsertPendingDisplayContent(connectionId, event.response.id, finishedToolInvocation, finishedToolTimelineMetadata);

      this.webSocketService.sendMessage(connectionId, {
        type: 'conversation.item.create',
        item: {
          type: 'function_call_output',
          call_id: functionCallItem.call_id,
          output: JSON.stringify(toolResponse),
        },
      });
      completedFunctionCallCount += 1;
    }

    if (waitingForTrackingDecision || completedFunctionCallCount === 0) {
      return;
    }

    // Keep the tool result, but let the new caller turn own the next reply.
    if (!this.responsePlayback.get(connectionId)?.get(event.response.id)) return;
    this.requestProviderResponseContinuation(connectionId, {
      responseId: event.response.id,
      reason: 'tool_outputs_ready',
    });
  }

  private requestProviderResponseContinuation(
    connectionId: string,
    context: { responseId?: string; reason: PendingClientPlaybackContinuation['reason'] }
  ): void {
    if (this.toolContinuationMode === 'immediate') {
      this.webSocketService.sendMessage(connectionId, { type: 'response.create' });
      return;
    }

    const continuationId = crypto.randomUUID();
    this.pendingClientPlaybackContinuationsById.set(continuationId, {
      connectionId,
      responseId: context.responseId,
      reason: context.reason,
      createdAt: new Date().toISOString(),
    });

    this.emitResponse({
      connectionId,
      data: {
        type: 'realtime.response.continuation.waiting_for_playback',
        playbackCancellation: true,
        continuationId,
        responseId: context.responseId ?? null,
        reason: context.reason,
      },
    });
  }

  private async saveAssistantMessageOutputs(
    event: ResponseDoneEvent,
    connectionId: string,
    messageOutputs: ConversationItem[] = this.getCompletedAssistantMessageOutputs(event, connectionId),
  ): Promise<void> {
    if (messageOutputs.length === 0) {
      return;
    }

    const conversationId = this.connectionContextService.getConversationId(connectionId);
    const userId = this.connectionContextService.getUserId(connectionId);

    if (!conversationId) {
      return;
    }

    const finalMessageOutputs = messageOutputs.filter(item => this.displayContentBuilder.getOutputItemPhase(item) !== 'commentary');
    const finalTextOutput = finalMessageOutputs[0] ?? messageOutputs[0];
    const finalTextContentItemId = finalTextOutput
      ? this.displayContentBuilder.buildTextContentItemIdForOutput(event.response.id, finalTextOutput.id, 0)
      : undefined;
    const responseTranscriptionContent = this.displayContentBuilder.getAssistantMessageText(
      finalMessageOutputs.length > 0 ? finalMessageOutputs : messageOutputs
    );
    this.loggerService.debug("Realtime WebSocket response completed.");

    const internalBlobId = this.getInternalAudioBlobId(event.response.id, conversationId);
    const hasOutputAudio = messageOutputs.some(item => item.content.some(contentPart => contentPart.type === 'output_audio'));

    const audioArchiveOutcome = hasOutputAudio
      ? await this.audioArchive.finalize(connectionId, event.response.id, internalBlobId)
      : undefined;

    const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
      providerResponseId: event.response.id,
      providerOutputItemId: finalTextOutput?.id,
      contentItemId: finalTextContentItemId,
    });

    const { assistantMessageId, archivedAudioItem } = await this.storeArchivedRealtimeAudio(
      audioArchiveOutcome,
      { userId, conversationId, responseId: event.response.id },
    );

    const archivedAudioContent: ContentItem[] = archivedAudioItem ? [archivedAudioItem] : [];

    const content: ContentItem[] = this.displayContentBuilder.removeIntermediateContentRepresentedByFinalText([
      ...this.consumePendingDisplayContent(connectionId, event.response.id, timelineMetadata),
      {
        type: 'text',
        ...(finalTextContentItemId ? { contentItemId: finalTextContentItemId } : {}),
        text: responseTranscriptionContent,
      },
      ...archivedAudioContent,
    ]);

    await this.savePendingUserTranscriptForInteraction(connectionId, timelineMetadata);

    this.realtimeWorkingContextRegistry.beginMessagePersistence(connectionId);

    const savedAssistantMessage = await this.messageAppService.saveMessage({
      ...(assistantMessageId ? { id: assistantMessageId } : {}),
      conversationId: conversationId,
      role: 'assistant',
      ...this.toMessageRealtimeMetadata(timelineMetadata),
      content: content
    }, userId ?? 'N/A').catch((error) => {
      this.realtimeWorkingContextRegistry.markUnknown(connectionId);
      throw error;
    });

    const savedAssistantMessageId = this.getCanonicalMessageId(savedAssistantMessage);

    if (savedAssistantMessageId) {
      this.realtimeWorkingContextRegistry.completeMessagePersistence(connectionId, savedAssistantMessageId);

      if (finalTextOutput?.id) {
        this.canonicalMessageIdsByProviderItemKey.set(
          this.getOutputItemKey(connectionId, finalTextOutput.id),
          savedAssistantMessageId,
        );
      }
    } else {
      this.realtimeWorkingContextRegistry.markUnknown(connectionId);
    }

    this.recordPersistedDisplayContentOwners(
      connectionId,
      savedAssistantMessage.id,
      content,
      userId ?? 'N/A',
      conversationId
    );

    this.emitCanonicalMessageCompleted(connectionId, timelineMetadata, savedAssistantMessage);

    this.realtimeTimelineProjector.markCompleted(this.getTimelineContext(connectionId));

    await this.conversationResponseNotificationService.notifyCompletedResponse({
      userId: userId ?? 'N/A',
      conversationId,
      messageId: savedAssistantMessage.id ?? null,
      content: savedAssistantMessage.content,
    });
  }

  /**
   * Handler for the 'response.output_item.added' event.
   */
  private async handleResponseOutputItemAdded(event: ResponseOutputItemAddedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Response output item added with ID: ${event.item.id} & request ID: ${connectionId}`);
    this.rememberOutputItem(connectionId, event.response_id, event.item);
    this.emitResponse({ connectionId: connectionId, data: event });

    if (event.item.type === 'message' && event.item.role === 'assistant') {
      const timelineMetadata = this.getAssistantTimelineMetadata(connectionId, {
        providerResponseId: event.response_id,
        providerOutputItemId: event.item.id,
        providerOutputIndex: event.output_index,
      });
      this.emitCanonicalEntryCreated(connectionId, timelineMetadata);
    }
  }

  /**
   * Handler for the 'response.output_item.done' event.
   */
  private async handleResponseOutputItemDone(event: ResponseOutputItemDoneEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Response output item done with ID: ${event.item.id} & request ID: ${connectionId}`);
    this.rememberOutputItem(connectionId, event.response_id, event.item);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'response.content_part.added' event.
   */
  private async handleResponseContentPartAdded(event: ResponseContentPartAddedEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Response content part added with ID: ${event.event_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'response.content_part.done' event.
   */
  private async handleResponseContentPartDone(event: ResponseContentPartDoneEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Response content part done with ID: ${event.event_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'response.text.delta' event.
   */
  private async handleResponseOutputTextDelta(event: ResponseOutputTextDeltaEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Response output text delta received for response ID: ${event.response_id} & request ID: ${connectionId}`);
    this.recordAssistantTextDelta(event, connectionId, 'text');
    this.emitResponse({ connectionId: connectionId, data: { ...event, type: 'response.output_text.delta' } });
    this.emitIntermediateDelta(event, connectionId);
    this.emitTextDelta(event, connectionId);
  }

  /**
   * Handler for the 'response.text.done' event.
   */
  private async handleResponseOutputTextDone(event: ResponseOutputTextDoneEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Response output text done for response ID: ${event.response_id} & request ID: ${connectionId}`);
    this.recordAssistantTextDone(event, connectionId, 'text');
    this.emitResponse({ connectionId: connectionId, data: { ...event, type: 'response.output_text.done' } });
  }

  /**
   * Handler for the 'response.output_audio_transcript.delta' event.
   */
  private async handleResponseOutputAudioTranscriptDelta(event: ResponseOutputAudioTranscriptDeltaEvent, connectionId: string): Promise<void> {
    if (!this.observePlayback(connectionId, event.response_id)) return;
    this.loggerService.debug(`Response output audio transcript delta received for response ID: ${event.response_id} & request ID: ${connectionId}`);
    this.recordAssistantTextDelta(event, connectionId, 'audio');
    this.emitResponse({ connectionId: connectionId, data: { ...event, type: 'response.output_audio_transcript.delta' } });
    this.emitIntermediateDelta(event, connectionId);
    this.emitTextDelta(event, connectionId);
  }

  /**
   * Handler for the 'response.output_audio_transcript.done' event.
   */
  private async handleResponseOutputAudioTranscriptDone(event: ResponseOutputAudioTranscriptDoneEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Response output audio transcript done for response ID: ${event.response_id} & request ID: ${connectionId}`);
    this.recordAssistantTextDone(event, connectionId, 'audio');
    this.emitResponse({ connectionId: connectionId, data: { ...event, type: 'response.output_audio_transcript.done' } });
  }

  /**
   * Handler for the 'response.output_audio.delta' event.
   */
  private async handleResponseOutputAudioDelta(event: ResponseOutputAudioDeltaEvent, connectionId: string): Promise<void> {
    if (!this.observePlayback(connectionId, event.response_id)) return;
    this.emitResponse({ connectionId: connectionId, data: { ...event, type: 'response.output_audio.delta' } });

    const conversationId = this.connectionContextService.getConversationId(connectionId);
    if (conversationId) {
      const buffer = Buffer.from(event.delta, 'base64');
      this.audioArchive.append(connectionId, event.response_id, buffer);
    }
  }

  /**
   * Handler for the 'response.output_audio.done' event.
   */
  private async handleResponseOutputAudioDone(event: ResponseOutputAudioDoneEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Response output audio done for response ID: ${event.response_id} & request ID: ${connectionId}`);

    const conversationId = this.connectionContextService.getConversationId(connectionId);
    if (conversationId) {
      const internalBlobId = this.getInternalAudioBlobId(event.response_id, conversationId);
      await this.audioArchive.finalize(connectionId, event.response_id, internalBlobId);
    }

    this.emitResponse({ connectionId: connectionId, data: { ...event, type: 'response.output_audio.done' } });
  }

  private async storeArchivedRealtimeAudio(
    outcome: RealtimeAudioArchiveOutcome | undefined,
    context: { userId?: string; conversationId: string; responseId: string },
  ): Promise<{ assistantMessageId?: string; archivedAudioItem?: ContentItem }> {
    if (outcome?.status !== "stored" || !context.userId) return {};

    const assistantMessageId = crypto.randomUUID();
    try {
      const archivedAudioItem = await this.contentMediaService.storeBinaryMedia({
        type: "audio",
        data: outcome.data,
        mimeType: outcome.mimeType,
      }, {
        userId: context.userId,
        conversationId: context.conversationId,
        messageId: assistantMessageId,
        scope: `realtime/${context.responseId}/audio`,
        origin: "realtime_audio",
        listed: false,
      });
      return { assistantMessageId, archivedAudioItem };
    } catch (error) {
      this.loggerService.warn("[RealtimeAudioArchive] Audio registration was unavailable.", {
        responseId: context.responseId,
        code: this.getSanitizedErrorCode(error),
      });
      return { assistantMessageId };
    }
  }

  private getSanitizedErrorCode(error: unknown): string {
    if (!error || typeof error !== "object" || !("code" in error)) return "unknown";
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code) ? code : "unknown";
  }

  /**
   * Handler for the 'response.function_call_arguments.delta' event.
   */
  private async handleResponseFunctionCallArgumentsDelta(event: ResponseFunctionCallArgumentsDeltaEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Function call arguments delta received for response ID: ${event.response_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'response.function_call_arguments.done' event.
   */
  private async handleResponseFunctionCallArgumentsDone(event: ResponseFunctionCallArgumentsDoneEvent, connectionId: string): Promise<void> {
    this.loggerService.debug(`Function call arguments done for response ID: ${event.response_id} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }

  /**
   * Handler for the 'rate_limits.updated' event.
   */
  private async handleRateLimitsUpdated(event: RateLimitsUpdatedEvent, connectionId: string): Promise<void> {
    this.loggerService.info(`OpenAI Realtime Rate limits updated: ${JSON.stringify(event.rate_limits)} & request ID: ${connectionId}`);
    this.emitResponse({ connectionId: connectionId, data: event });
  }
}
