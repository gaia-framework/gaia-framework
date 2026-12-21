import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { EventDispatcher } from "../../../base/realtime/RealtimeEventDispatcher.js";
import { WebSocketService } from "../../../../../../domain/ports/services/realtime/WebSocketService.js";
import { ToolExecutor } from "../../../../tools/base/ToolExecutor.js";
import { GoogleRealtimeEventHandlerMap } from "./GoogleRealtimeEventHandlerMap.js";
import { isGoogleTurnComplete, FunctionToolCall, FunctionToolResponse, ToolCallCancellationEvent, ServerContentEvent, ServerEvent, SetupCompleteEvent, ToolCallEvent, ToolCallResponseEvent } from "./types.js";
import { WebSocketErrorPayload, WebSocketResponsePayload } from "../../../../../../../shared/types/WebSocketEventPayload.js";
import { ConnectionContextService } from "../../../../../../domain/ports/services/realtime/ConnectionContextService.js";
import { RealtimeWorkingContextRegistry } from "../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js";
import { createToolExecutionContext } from "../../../../../../domain/services/tools/ToolExecutionContextPolicy.js";
import { RealtimeTranscriptSession } from "../../../../../../application/services/realtime/RealtimeTranscriptSession.js";
import type { MessageAppService } from "../../../../../../application/services/messages/MessageAppService.js";
import type { ConversationService } from "../../../../../../domain/services/conversations/ConversationService.js";
import type { ContentMediaService } from "../../../../../../domain/ports/services/media/ContentMediaService.js";
import { ToolExecutionFailure, toModelVisibleToolFailure } from '../../../../tools/executors/ToolExecutionFailure.js';

import type { ConfigService } from '@gaia-framework/config';
import type { ToolRegistry } from '../../../../tools/registry/ToolRegistry.js';
import type { RealtimeToolApprovalDecisionInput } from '../../../../../../domain/ports/speech/RealtimeProvider.js';
import { GoogleRealtimeToolApprovals } from './GoogleRealtimeToolApprovals.js';

import type { FunctionToolSchema } from '../../../../../../domain/models/tools/schemas/FunctionToolSchema.js';
import { GoogleRealtimeToolContracts } from './GoogleRealtimeToolContracts.js';

interface GoogleHandlerState {
  approvals: GoogleRealtimeToolApprovals;
  contracts: GoogleRealtimeToolContracts;
  calls: Map<string, Promise<FunctionToolResponse>>;
  cancelled: Set<string>;
  responded: Set<string>;
  signatures: Map<string, string>;
  transcript: RealtimeTranscriptSession;
  resultBytes: number;
  waitsForIdle: boolean;
  interruptedCompletion?: Promise<void>;
}

export class GoogleRealtimeEventHandlerRegistry {
  private readonly states = new Map<string, GoogleHandlerState>();

  configure(connectionId: string, schemas: readonly FunctionToolSchema[] = [], waitsForIdle = false, provider: 'google' | 'vertex' = 'google'): void {
    const transcript = new RealtimeTranscriptSession({
      connectionId, userId: this.connectionContextService.getUserId(connectionId),
      conversationId: this.connectionContextService.getConversationId(connectionId),
    }, this.messageAppService, this.conversationService, this.workingContextRegistry,
    data => this.emitResponse({ connectionId, data }),
    () => {
      this.loggerService.warn('Google realtime transcript persistence failed.');
      if (this.states.get(connectionId)?.transcript === transcript) this.emitError({ connectionId,
        error: { code: 'realtime_message_persistence_failed', message: 'Call text could not be saved. Copy visible text before leaving this page.' } });
    }, {
      media: this.contentMediaService,
      onUnavailable: () => this.loggerService.warn('Google realtime audio archive unavailable; streamed playback and transcript retained.'),
    });
    const approvals = new GoogleRealtimeToolApprovals(connectionId, this.connectionContextService.getUserId(connectionId), this.connectionContextService.getConversationId(connectionId),
      this.config, this.tools, (id, item) => transcript.projectToolInvocation(id, item), provider);
    this.states.set(connectionId, { approvals, contracts: new GoogleRealtimeToolContracts(schemas), waitsForIdle, calls: new Map(), cancelled: new Set(), responded: new Set(), signatures: new Map(), transcript, resultBytes: 0 });
  }

  clear(connectionId: string): void {
    this.states.get(connectionId)?.approvals.close();
    this.states.get(connectionId)?.transcript.close();
    this.states.delete(connectionId);
  }

  async submitToolApprovalDecision(connectionId: string, input: RealtimeToolApprovalDecisionInput): Promise<void> {
    const state = this.states.get(connectionId);
    if (!state) throw new Error('Realtime call unavailable');

    await state.approvals.decide(input);
  }

  recordText(connectionId: string, text: string): void {
    const transcript = this.states.get(connectionId)?.transcript;
    transcript?.append('user', text);
    transcript?.finishInput();
  }

  constructor(
    private readonly dispatcher: EventDispatcher<GoogleRealtimeEventHandlerMap, ServerEvent>,
    private readonly loggerService: LoggerService,
    private readonly emitResponse: (payload: WebSocketResponsePayload) => void,
    private readonly emitError: (payload: WebSocketErrorPayload) => void,
    private readonly webSocketService: WebSocketService,
    private readonly toolExecutor: ToolExecutor,
    private readonly connectionContextService: ConnectionContextService,
    private readonly workingContextRegistry: RealtimeWorkingContextRegistry,
    private readonly messageAppService: MessageAppService,
    private readonly conversationService: ConversationService,
    private readonly config: ConfigService,
    private readonly tools: ToolRegistry,
    private readonly contentMediaService?: ContentMediaService,
  ) {
  }

  /**
   * Registers all event handlers with the dispatcher.
   */
  public async register(): Promise<void> {
    this.dispatcher.on("setupComplete", this.handleSessionCreated.bind(this));
    this.dispatcher.on("serverContent", this.handleServerContent.bind(this));
    this.dispatcher.on("toolCall", this.handleToolCall.bind(this));
    this.dispatcher.on("toolCallCancellation", this.handleCancellation.bind(this));
  }

  private async handleServerContent(event: ServerContentEvent, connectionId: string): Promise<void> {
    const content = event.serverContent;
    const state = this.states.get(connectionId);
    if (!state) return;
    const emit = (data: object) => this.emitResponse({ connectionId, data });
    this.publishAudio(connectionId, state.transcript, content);

    if (content.interrupted) {
      // Co-located output belongs to the interrupted response; input can belong
      // to the new utterance. Google's following turnComplete closes the old turn.
      this.publishOutput(connectionId, state, content.outputTranscription?.text);
      state.interruptedCompletion = state.transcript.finishTurn(true);
      emit({ type: 'input_audio_buffer.speech_started' });
    }
    this.applyInputTranscription(state.transcript, content);
    if (!content.interrupted) this.publishOutput(connectionId, state, content.outputTranscription?.text);
    // In ordinary calls generationComplete precedes the playback boundary. During
    // background reasoning it can precede further speech from the same interaction.
    const generated = content.generationComplete && !content.interrupted && !state.waitsForIdle
      ? state.transcript.finishGeneration() : undefined;
    if (isGoogleTurnComplete(content, state.waitsForIdle)) {
      const completion = state.interruptedCompletion ?? state.transcript.finishTurn();
      state.interruptedCompletion = undefined;
      await completion;
      if (this.states.get(connectionId) === state) emit({ type: 'response.done' });
    } else await generated;
  }

  private publishAudio(connectionId: string, transcript: RealtimeTranscriptSession, content: ServerContentEvent['serverContent']): void {
    for (const part of content.modelTurn?.parts ?? []) {
      if (part.inlineData?.mimeType?.startsWith('audio/pcm') && part.inlineData.data) {
        this.emitResponse({ connectionId, data: { type: 'response.output_audio.delta', delta: part.inlineData.data } });
        if (/^audio\/pcm;\s*rate=24000\s*$/i.test(part.inlineData.mimeType)) {
          transcript.appendAssistantAudio(Buffer.from(part.inlineData.data, 'base64'));
        }
      }
    }
  }

  private applyInputTranscription(transcript: RealtimeTranscriptSession, content: ServerContentEvent['serverContent']): void {
    if (content.inputTranscription?.text) {
      transcript.append('user', content.inputTranscription.text);
    }
    if (content.inputTranscription?.finished) transcript.finishInput();
    if (typeof content.interimInputTranscription?.text === 'string') {
      transcript.replaceInputHypothesis(content.interimInputTranscription.text);
    }
  }

  private publishOutput(connectionId: string, state: GoogleHandlerState, text?: string): void {
    if (!text) return;
    const metadata = state.transcript.append('assistant', text);
    // Keep the legacy event for non-timeline clients; canonical clients deduplicate it.
    this.emitResponse({ connectionId, data: {
      type: 'response.output_audio_transcript.delta', ...metadata, timelineItemId: metadata?.itemId, delta: text,
    } });
  }

  /**
   * Handler for the 'setupComplete' event.
   */
  private async handleSessionCreated(event: SetupCompleteEvent, connectionId: string): Promise<void> {
    if (!this.states.has(connectionId)) this.configure(connectionId);
    this.workingContextRegistry.start(
      connectionId,
      this.connectionContextService.getConversationId(connectionId),
    );
    this.workingContextRegistry.setKnownMessages(connectionId, []);

    const eventToSend = {
      type: 'session.created'
    };

    this.emitResponse({ connectionId: connectionId, data: eventToSend });
  }

  private async handleToolCall(event: ToolCallEvent, connectionId: string): Promise<void> {
    const state = this.states.get(connectionId);
    if (!state) return;
    for (const call of event.toolCall.functionCalls) {
      if (state.cancelled.has(call.id) || state.responded.has(call.id)) continue;
      const signature = JSON.stringify([call.name, call.args]);
      if (state.signatures.has(call.id) && state.signatures.get(call.id) !== signature) throw new Error('Conflicting Google tool call identity');
      let execution = state.calls.get(call.id);
      if (!execution) {
        if (state.calls.size >= 256) throw new Error('Google realtime tool-call limit reached');
        state.signatures.set(call.id, signature);
        execution = this.executeTool(call, connectionId, state);
        state.calls.set(call.id, execution);
      }
      const result = await execution;
      // A late completion cannot escape cancellation, logout, or connection ownership.
      if (this.states.get(connectionId) !== state) return;
      if (state.cancelled.has(call.id) || state.responded.has(call.id)) continue;
      state.responded.add(call.id);
      const payload: ToolCallResponseEvent = { toolResponse: { functionResponses: [result] } };
      this.webSocketService.sendMessage(connectionId, payload);
    }
  }

  private async executeTool(
    call: FunctionToolCall,
    connectionId: string,
    state: GoogleHandlerState
  ): Promise<FunctionToolResponse> {
    try {
      // Google can omit args for a parameterless function. Missing required fields still fail the declared schema.
      if (call.args === undefined) call = { ...call, args: {} };
      const error = state.contracts.error(call.name, call.args);
      if (error) return { id: call.id, name: call.name, response: { error } };

      const workingContext = this.workingContextRegistry.snapshot(connectionId);

      const context = createToolExecutionContext({
        userId: this.connectionContextService.getUserId(connectionId),
        // The connection's offered contracts already admitted this exact function above.
        selectedFunctionNames: this.tools.findToolForFunction(call.name)?.requiresExplicitSelection ? [call.name] : undefined,
        conversationId: workingContext.conversationId,
        workingContext: workingContext.state === 'known' ? { messageIds: workingContext.messageIds } : undefined,
      });
      const output = await state.approvals.run(call, context, async (args, signal, approved) => {
        const result = await this.toolExecutor.execute({
          toolName: call.name, toolArguments: args, providerToolCallId: call.id,
          context: approved ?? (signal ? { ...context, abortSignal: signal } : context),
        });

        // Bound retained results before displaying an approved result or sending it to Google.
        const bytes = Buffer.byteLength(JSON.stringify(result) ?? '');
        if (state.resultBytes + bytes > 2 * 1024 * 1024 - 1024) throw new Error('Realtime tool output limit');
        state.resultBytes += bytes;

        return result;
      });

      return { id: call.id, name: call.name, response: { output: JSON.stringify(output) } };
    } catch (error) {
      this.loggerService.warn('Google realtime tool failed or was not authorized.');

      return {
        id: call.id, name: call.name, response: error instanceof ToolExecutionFailure
          ? { ...toModelVisibleToolFailure(error) }
          : { error: 'Tool execution failed or was not authorized.' }
      };
    }
  }

  private async handleCancellation(event: ToolCallCancellationEvent, connectionId: string): Promise<void> {
    const state = this.states.get(connectionId);
    if (!state) return;
    for (const id of event.toolCallCancellation.ids) {
      if (state.cancelled.size >= 256) throw new Error('Google realtime cancellation limit reached');
      state.cancelled.add(id);
      state.approvals.cancel(id);
    }
  }
}
