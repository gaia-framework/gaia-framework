import { isCodeChatTool } from '../utils/codeChatTools';
import { hasViewableWebSources } from '../utils/messageWebSources';
import { useEffect, useLayoutEffect, useState, useCallback, useRef } from 'react';
import { RealtimePlayback } from '../lib/audio/RealtimePlayback';
import { useAudioSession } from './audio/useAudioSession';
import { useWebSocket } from './useWebSocket';
import logger from '../utils/logger';
import { useSettings } from './useSettings';
import { useMessages } from './useMessages';
import type { MessageContentItem } from '../types';
import { createRunFailureNotice, retainIntermediateContent } from '../utils/runMessageUtils';
import { retainToolContent } from '../utils/toolPresentation';
import { enabledSettingToolNames } from '../utils/runTools';
import type { VoiceDelegationMode, VoiceModel, VoiceTranscriptEntry } from '@gaia-framework/browser-sdk';
import { useLiveVoiceProtocol } from './voice/useLiveVoiceProtocol';
import { useAuth } from './useAuth';

function liveCaptionIdentity(entry: VoiceTranscriptEntry) {
  return {
    sessionId: entry.sessionId,
    entryId: entry.id,
    entryIndex: entry.index,
    voice: { sessionId: entry.sessionId, kind: 'spoken' as const },
    messageId: entry.messageId,
    contentItemId: entry.id
  };
}

interface RealtimeConfigureMessage {
  type: 'realtime.configure';
  payload: {
    useAudio: true;
    instructions?: string;
    useUserInstructions?: boolean;
    tools?: Array<{ name: string }>;
    voice?: string;
    model?: string;
  };
}

interface VoiceChatState {
  connectionStatus: string;
  effectiveModel?: string;
  realtimeSessionId?: string;
  messages: string[];
  audioMessages: string[];
  transcript: string;
  platform: string;
}

interface UseVoiceChatProps {
  backendUrl: string;
  initialPlatform?: string;
  isActive: boolean;
  conversationId?: string;
  sessionInstructions?: string;
  delegationMode?: VoiceDelegationMode;
  sessionVoice?: string;
  sessionModel?: VoiceModel;
  onRealtimeMessagePersisted?: (role: 'user' | 'assistant', sequence?: number | null) => void;
}

interface UseVoiceChatResult extends VoiceChatState {
  live: ReturnType<typeof useLiveVoiceProtocol>;
  setPlatform: (platform: string) => void;
  sendTextMessage: (text: string) => void | Promise<void>;
  submitToolApprovalDecision: (approvalRequestId: string, decision: 'approve' | 'reject') => void;
  endSession: () => void;
  startSession: () => void;
}

export function useVoiceChat({
  backendUrl,
  initialPlatform = 'azure',
  isActive,
  conversationId,
  sessionInstructions,
  delegationMode,
  sessionVoice,
  sessionModel,
  onRealtimeMessagePersisted,
}: UseVoiceChatProps): UseVoiceChatResult {
  const isLive = sessionModel?.runtime === 'live';
  const [connectionStatus, setConnectionStatus] = useState('Disconnected');
  const [effectiveModel, setEffectiveModel] = useState<string>();
  const [realtimeSessionId, setRealtimeSessionId] = useState<string>();
  const [messages, setMessages] = useState<string[]>([]);
  const [audioMessages, setAudioMessages] = useState<string[]>([]);
  const [transcript, setTranscript] = useState('');
  const [platform, setPlatform] = useState<string>(initialPlatform);
  const [active, setActive] = useState(isActive);
  const { settings } = useSettings();
  const auth = useAuth();
  const {
    addUserMessage,
    registerRealtimeMessageItem,
    removeRealtimeMessageItem,
    updateStreamingAssistantMessage,
    updateStreamingAssistantContentItem,
    completeStreamingAssistantMessage,
    addRunFailure = () => undefined,
  } = useMessages();
  const sendJsonMessageRef = useRef<(payload: unknown) => void>(() => undefined);
  const sendBinaryMessageRef = useRef<(payload: Uint8Array) => void>(() => undefined);
  const bufferedAmountRef = useRef<() => number>(() => 0);
  const closeRef = useRef<() => void>(() => undefined);
  const connectRef = useRef<() => void>(() => undefined);
  const rawSendRef = useRef<(data: string | Uint8Array) => void>(() => {
    throw new Error('Voice connection is not open');
  });
  const textByContentItemIdRef = useRef<Map<string, string>>(new Map());
  const userTranscriptItemIdsRef = useRef<Set<string>>(new Set());
  const playbackRef = useRef(new RealtimePlayback());

  const getRealtimeMessageOptions = useCallback((jsonData: any) => {
    const options: {
      sessionId?: string;
      turnId?: string;
      entryId?: string;
      entryIndex?: number;
      previousEntryId?: string | null;
      timelineItemId?: string;
      previousItemId?: string | null;
      receivedSequence?: number;
      contentItemId?: string;
      sequence?: number;
    } = {};

    if (typeof jsonData.sessionId === 'string') {
      options.sessionId = jsonData.sessionId;
    }

    if (typeof jsonData.turnId === 'string') {
      options.turnId = jsonData.turnId;
    }

    if (typeof jsonData.entryId === 'string') {
      options.entryId = jsonData.entryId;
    }

    if (typeof jsonData.entryIndex === 'number') {
      options.entryIndex = jsonData.entryIndex;
    }

    if (typeof jsonData.previousEntryId === 'string') {
      options.previousEntryId = jsonData.previousEntryId;
    } else if (jsonData.previousEntryId === null) {
      options.previousEntryId = null;
    }

    if (typeof jsonData.timelineItemId === 'string') {
      options.timelineItemId = jsonData.timelineItemId;
    } else if (typeof jsonData.firstTimelineItemId === 'string') {
      options.timelineItemId = jsonData.firstTimelineItemId;
    } else if (typeof jsonData.itemId === 'string') {
      options.timelineItemId = jsonData.itemId;
    } else if (typeof jsonData.id === 'string') {
      options.timelineItemId = jsonData.id;
    }

    if (typeof jsonData.previousItemId === 'string') {
      options.previousItemId = jsonData.previousItemId;
    } else if (jsonData.previousItemId === null) {
      options.previousItemId = null;
    }

    if (typeof jsonData.receivedSequence === 'number') {
      options.receivedSequence = jsonData.receivedSequence;
    }

    if (typeof jsonData.sequence === 'number') {
      options.sequence = jsonData.sequence;
    }

    if (typeof jsonData.contentItemId === 'string') {
      options.contentItemId = jsonData.contentItemId;
    }

    return options;
  }, []);

  const hasRealtimeMessageMetadata = useCallback((jsonData: any) => (
    (typeof jsonData.entryId === 'string' || typeof jsonData.timelineItemId === 'string'
      || typeof jsonData.itemId === 'string'
      || typeof jsonData.id === 'string')
    && typeof jsonData.sessionId === 'string'
  ), []);

  const realtimeCanonicalSessionActiveRef = useRef(false);

  const getTextFromContent = useCallback((content: MessageContentItem[]) => (
    content
      .filter((item): item is MessageContentItem & { type: 'text'; text: string } => item.type === 'text'
        && typeof item.text === 'string')
      .map((item) => item.text.trim())
      .filter(Boolean)
      .join('\n\n')
  ), []);

  const appendMessage = useCallback((message: string, type: 'sent' | 'received' | 'info' | 'error' = 'info') => {
    const prefixMap = {
      sent: 'Sent: ',
      received: 'Received: ',
      info: 'Info: ',
      error: 'Error: ',
    };

    setMessages(prev => {
      const newMessages = [...prev, `${prefixMap[type]}${message}`];

      return newMessages.length > 20 ? newMessages.slice(-20) : newMessages;
    });
  }, []);

  const appendAudioMessage = useCallback((message: string, type: 'sent' | 'received' | 'info' | 'error' = 'info') => {
    const prefixMap = {
      sent: 'Sent: ',
      received: 'Received: ',
      info: 'Info: ',
      error: 'Error: ',
    };

    setAudioMessages(prev => {
      const newAudioMessages = [...prev, `${prefixMap[type]}${message}`];

      return newAudioMessages.length > 20 ? newAudioMessages.slice(-20) : newAudioMessages;
    });
  }, []);

  const clearAssistantOutput = useCallback(() => {
    setTranscript('');
  }, []);

  const resetRealtimeSessionState = useCallback(() => {
    setRealtimeSessionId(undefined);
    realtimeCanonicalSessionActiveRef.current = false;
    textByContentItemIdRef.current.clear();
    userTranscriptItemIdsRef.current.clear();
    playbackRef.current = new RealtimePlayback();
  }, []);

  const handleBinaryMessage = useCallback((data: ArrayBuffer) => {
    appendMessage(`Received binary data (${data.byteLength} bytes).`, 'received');
  }, [appendMessage]);

  const { startRecording, stopRecording, purgeMicrophone, setMicrophoneMuted, playAudioFromBase64, clearPlayer, waitForPlaybackCompletion } = useAudioSession({
    continuousDuplex: isLive,
    getBufferedAmount: () => bufferedAmountRef.current(),
    onCaptureError: () => {
      if (isLive)
        live.fail('Microphone capture stopped. Check your microphone and reconnect the call.');
    },
    onAudioChunk: (pcm16Array) => {
      if (isLive) {
        live.capture(pcm16Array);

        return;
      }

      sendBinaryMessage(pcm16Array);
      appendAudioMessage(`Sent audio chunk (${pcm16Array.length} bytes)`, 'sent');
    }
  });

  const live = useLiveVoiceProtocol({
    startMicrophone: startRecording,
    stopMicrophone: stopRecording,
    purgeMicrophone: () => purgeMicrophone?.(),
    onStatus: setConnectionStatus,
    onModel: setEffectiveModel,
    muteMicrophone: muted => setMicrophoneMuted?.(muted),
    onTypedMessage: (messageId, text, images) => {
      if (conversationId)
        addUserMessage(text, conversationId, images, { messageId });
    },
    onCaptionPersisted: (entry, sequence) => {
      if (conversationId)
        registerRealtimeMessageItem(conversationId, entry.speaker, { ...liveCaptionIdentity(entry), sequence });
    },
    onCaption: entry => {
      if (!conversationId)
        return;

      const options = liveCaptionIdentity(entry);

      registerRealtimeMessageItem(conversationId, entry.speaker, options);

      if (entry.speaker === 'user')
        addUserMessage(entry.text, conversationId, undefined, options);
      else {
        setTranscript(entry.text);
        updateStreamingAssistantContentItem(
          conversationId,
          { type: 'text', text: entry.text, contentItemId: entry.id },
          options
        );
      }
    },
  });

  const {
    accept: liveAccept,
    open: liveOpen,
    transportClosed: liveTransportClosed,
    stopMedia: liveStopMedia,
    sendText: liveSendText,
    close: liveClose,
    preparePlayback: livePreparePlayback,
    begin: liveBegin,
  } = live;

  const handleTextMessage = useCallback((data: string) => {
    if (isLive) {
      liveAccept(data);

      return;
    }

    let jsonData: any;

    try {
      jsonData = JSON.parse(data);
      appendMessage(`${jsonData.type}\n${JSON.stringify(jsonData)}`, 'received');
    } catch (error) {
      if (data.startsWith('Error handling received websocket message:')) {
        appendMessage(data, 'error');
      } else {
        appendMessage(`Received invalid JSON: ${data}`, 'received');
      }

      logger.error('JSON Parse Error:', error);

      return;
    }

    if (typeof jsonData.type === 'string' && jsonData.type.startsWith('conversation.entry.')
      && hasRealtimeMessageMetadata(jsonData)) {
      setRealtimeSessionId(jsonData.sessionId);
    }

    const playback = playbackRef.current;
    const identifier = jsonData.response_id ?? jsonData.responseId ?? jsonData.response?.id;
    const responseId = typeof identifier === 'string' ? identifier : undefined;
    const entryId = jsonData.entryId ?? jsonData.timelineItemId;
    const clearPlayback = () => {
      clearAssistantOutput();
      clearPlayer();
    };

    switch (jsonData.type) {
      case 'realtime.model':
        setEffectiveModel(jsonData.model);
        break;
      case 'realtime.reconnecting':
        setConnectionStatus('Reconnecting');
        appendMessage('Restoring provider connection. Audio is temporarily buffered.', 'info');
        break;
      case 'realtime.resumed':
        setEffectiveModel(jsonData.model);
        setConnectionStatus('Ready');
        appendMessage('Provider connection restored.', 'info');
        break;
      case 'realtime.configured':
        appendMessage('Realtime session configured. Starting audio recording.', 'info');
        setConnectionStatus('Ready');
        startRecording();
        break;

      case 'session.created':
        appendMessage('Provider session created.', 'info');
        break;

      case 'response.created':
        playback.observe(responseId);
        break;

      case 'response.output_audio_transcript.delta':
        if (realtimeCanonicalSessionActiveRef.current || !playback.observe(responseId)) {
          break;
        }

        if (jsonData.delta) {
          setTranscript(prev => prev + jsonData.delta);
        } else {
          logger.warn('No transcript found in response.output_audio_transcript.delta event.');
        }

        break;

      case 'conversation.item.input_audio_transcription.completed':
        {
          if (!conversationId || typeof jsonData.transcript !== 'string') {
            break;
          }

          if (hasRealtimeMessageMetadata(jsonData)) {
            const transcript = typeof jsonData.transcript === 'string' ? jsonData.transcript.trim() : '';

            if (!transcript && conversationId) {
              removeRealtimeMessageItem(conversationId, getRealtimeMessageOptions(jsonData));
            }

            break;
          }

          if (!jsonData.transcript.trim()) {
            break;
          }

          const itemId = typeof jsonData.item_id === 'string' ? jsonData.item_id : undefined;

          if (itemId) {
            if (userTranscriptItemIdsRef.current.has(itemId)) {
              break;
            }

            userTranscriptItemIdsRef.current.add(itemId);
          }

          addUserMessage(jsonData.transcript.trim(), conversationId, undefined, getRealtimeMessageOptions(jsonData));
          break;
        }

      case 'conversation.entry.delta':
        {
          if (!conversationId || !jsonData.delta || !hasRealtimeMessageMetadata(jsonData) || !playback.acceptsEntry(entryId)) {
            break;
          }

          realtimeCanonicalSessionActiveRef.current = true;

          const contentItemId = typeof jsonData.contentItemId === 'string'
            ? jsonData.contentItemId
            : typeof jsonData.messageId === 'string'
              ? jsonData.messageId
              : undefined;
          const contentKey = contentItemId
            ?? (typeof jsonData.timelineItemId === 'string' ? jsonData.timelineItemId : undefined)
            ?? (typeof jsonData.itemId === 'string' ? jsonData.itemId : undefined);

          if (!contentKey) {
            break;
          }

          const nextText = `${textByContentItemIdRef.current.get(contentKey) ?? ''}${jsonData.delta}`;

          textByContentItemIdRef.current.set(contentKey, nextText);

          const entryRole = jsonData.entryRole === 'user' || jsonData.entryRole === 'assistant'
            ? jsonData.entryRole
            : jsonData.role;

          if (entryRole === 'user') {
            const trimmedText = nextText.trim();

            if (trimmedText) {
              addUserMessage(trimmedText, conversationId, undefined, getRealtimeMessageOptions(jsonData));
            }
          } else if (entryRole === 'assistant' && settings.streamingEnabled) {
            const contentType = jsonData.contentType === 'intermediate_text'
              ? 'intermediate_text'
              : 'text';

            if (!retainIntermediateContent({ type: contentType, contentItemId }, settings.showIntermediateMessages)) {
              break;
            }

            updateStreamingAssistantMessage(conversationId, nextText, {
              ...getRealtimeMessageOptions(jsonData),
              contentType,
              contentItemId,
            });
          }

          break;
        }

      case 'conversation.entry.content_item.updated':
        {
          if (!conversationId || !hasRealtimeMessageMetadata(jsonData)) {
            break;
          }

          realtimeCanonicalSessionActiveRef.current = true;

          const contentItem = jsonData.contentItem ?? (
            typeof jsonData.text === 'string'
              ? {
                type: 'text',
                text: jsonData.text,
                ...(typeof jsonData.contentItemId === 'string' ? { contentItemId: jsonData.contentItemId } : {})
              }
              : undefined
          );
          const entryRole = jsonData.entryRole === 'user' || jsonData.entryRole === 'assistant'
            ? jsonData.entryRole
            : jsonData.role;

          if (entryRole === 'user' && contentItem?.type === 'text' && typeof contentItem.text === 'string') {
            const trimmedText = contentItem.text.trim();

            if (!trimmedText) {
              break;
            }

            const options = getRealtimeMessageOptions(jsonData);
            const contentItemId = options.contentItemId ?? options.timelineItemId;

            if (contentItemId) {
              textByContentItemIdRef.current.set(contentItemId, contentItem.text);
            }

            addUserMessage(trimmedText, conversationId, undefined, options);
            break;
          }

          if (!contentItem || typeof contentItem !== 'object') {
            break;
          }

          if (!retainIntermediateContent(contentItem, settings.showIntermediateMessages)) {
            break;
          }

          if (contentItem.type === 'reasoning_text' && settings.showReasoningText === false) {
            break;
          }

          if (!retainToolContent(contentItem, settings.showToolInvocations)) {
            break;
          }

          // Keep tool results and saved messages after the spoken reply was cut short.
          if (contentItem.type === 'text' && !playback.acceptsEntry(entryId)) break;

          if (entryRole === 'assistant' || jsonData.role === 'tool') {
            updateStreamingAssistantContentItem(
              conversationId,
              contentItem as MessageContentItem,
              getRealtimeMessageOptions(jsonData)
            );
          }

          break;
        }

      case 'conversation.entry.created':
        {
          const entryData = hasRealtimeMessageMetadata(jsonData) ? jsonData : jsonData.item;

          if (!entryData || !hasRealtimeMessageMetadata(entryData)) {
            break;
          }

          const role = entryData.entryRole === 'assistant'
            ? 'assistant'
            : entryData.entryRole === 'user'
              ? 'user'
              : entryData.role === 'assistant'
                ? 'assistant'
                : entryData.role === 'user'
                  ? 'user'
                  : undefined;

          if (!role) {
            break;
          }

          const id = entryData.entryId ?? entryData.timelineItemId;
          if (!playback.acceptsEntry(id)) break;
          if (role === 'assistant') playback.entry(id);
          if (conversationId) registerRealtimeMessageItem(conversationId, role, getRealtimeMessageOptions(entryData));
          break;
        }

      case 'conversation.entry.interrupted':
      case 'conversation.item.interrupted':
        if (playback.interruptEntry(entryId)) clearPlayback();
        break;

      case 'response.output_audio.delta':
        playback.schedule(responseId, () => playAudioFromBase64(typeof jsonData.delta === 'string' ? jsonData.delta : ''));

        break;

      case 'realtime.response.continuation.waiting_for_playback':
        {
          if (typeof jsonData.continuationId !== 'string' || !jsonData.continuationId.trim()) {
            break;
          }

          const continuationId = jsonData.continuationId;

          void playback.receipt(continuationId, responseId, waitForPlaybackCompletion, jsonData.reason).then(result => {
            if (!result || playback !== playbackRef.current) return;
            if (result === 'cancelled' && jsonData.playbackCancellation !== true) return;
            sendJsonMessageRef.current({
              type: 'realtime.response.continuation.playback_' + result,
              continuationId,
            });
          });
          break;
        }

      case 'input_audio_buffer.speech_started':
        appendAudioMessage('<< Speech Started >>', 'info');
        playback.interrupt();
        clearPlayback();
        break;

      case 'response.done':
        if (['failed', 'cancelled', 'incomplete'].includes(jsonData.response?.status)) {
          if (playback.interrupt(responseId)) clearPlayback();
          appendMessage('Response stopped.', 'info');
        } else {
          playback.complete(responseId);
          appendMessage('Response completed.', 'info');
        }
        break;

      case 'conversation.entry.completed':
        {
          if (!conversationId || !Array.isArray(jsonData.message?.content) || !hasRealtimeMessageMetadata(jsonData)) {
            break;
          }

          realtimeCanonicalSessionActiveRef.current = true;

          if (jsonData.entryRole === 'user' || jsonData.message?.role === 'user') {
            const text = getTextFromContent(jsonData.message.content);

            if (text) {
              addUserMessage(text, conversationId, undefined, {
                ...getRealtimeMessageOptions(jsonData),
                messageId: typeof jsonData.message.id === 'string' ? jsonData.message.id : undefined,
                sequence: typeof jsonData.message.sequence === 'number' ? jsonData.message.sequence : undefined,
              });
              onRealtimeMessagePersisted?.(
                'user',
                typeof jsonData.message.sequence === 'number' ? jsonData.message.sequence : undefined
              );
            }

            break;
          }

          if (jsonData.entryRole !== 'assistant' && jsonData.message?.role !== 'assistant') {
            break;
          }

          const displayContent = jsonData.message.content.filter((item: MessageContentItem) => (
            retainIntermediateContent(item, settings.showIntermediateMessages)
            && (settings.showReasoningText !== false || item.type !== 'reasoning_text')
            && retainToolContent(item, settings.showToolInvocations)
          ));

          if (!displayContent.length && !hasViewableWebSources(jsonData.message)) {
            removeRealtimeMessageItem(conversationId, getRealtimeMessageOptions(jsonData));
            onRealtimeMessagePersisted?.(
              'assistant',
              typeof jsonData.message.sequence === 'number' ? jsonData.message.sequence : undefined
            );
            break;
          }

          completeStreamingAssistantMessage(displayContent, conversationId, {
            ...getRealtimeMessageOptions(jsonData),
            ...(jsonData.message.conversationSources ? { conversationSources: jsonData.message.conversationSources } : {}),
            ...(jsonData.message.webSources ? { webSources: jsonData.message.webSources } : {}),
            ...(['interrupted', 'failed'].includes(jsonData.entryStatus) ? { isIncomplete: true } : {}),
            messageId: typeof jsonData.message.id === 'string' ? jsonData.message.id : undefined,
            sequence: typeof jsonData.message.sequence === 'number' ? jsonData.message.sequence : undefined,
          });
          onRealtimeMessagePersisted?.(
            'assistant',
            typeof jsonData.message.sequence === 'number' ? jsonData.message.sequence : undefined
          );
          break;
        }

      case 'conversation.message.persisted':
        {
          const persistedMessage = jsonData.message;
          const targetConversationId = conversationId ?? (typeof persistedMessage?.conversationId === 'string' ? persistedMessage.conversationId : undefined);

          if (!targetConversationId || !Array.isArray(persistedMessage?.content)) {
            break;
          }

          realtimeCanonicalSessionActiveRef.current = true;

          const displayContent = persistedMessage.content.filter((item: MessageContentItem) => (
            retainIntermediateContent(item, settings.showIntermediateMessages)
            && (settings.showReasoningText !== false || item.type !== 'reasoning_text')
            && retainToolContent(item, settings.showToolInvocations)
          ));

          const persistedSource = persistedMessage.realtime?.source ?? {};
          const persistedMetadata = {
            ...jsonData,
            ...(typeof persistedSource.sessionId === 'string' ? { sessionId: persistedSource.sessionId } : {}),
            ...(typeof persistedSource.turnId === 'string' ? { turnId: persistedSource.turnId } : {}),
            ...(typeof persistedSource.entryId === 'string' ? { entryId: persistedSource.entryId } : {}),
            ...(typeof persistedSource.timelineItemId === 'string' ? { timelineItemId: persistedSource.timelineItemId } : {}),
            ...(typeof persistedSource.contentItemId === 'string' ? { contentItemId: persistedSource.contentItemId } : {}),
          };
          const realtimeOptions = getRealtimeMessageOptions(persistedMetadata);

          if (!hasRealtimeMessageMetadata(realtimeOptions)) {
            break;
          }

          if (persistedMessage.role === 'user') {
            const text = getTextFromContent(displayContent);

            if (text) {
              addUserMessage(text, targetConversationId, undefined, {
                ...realtimeOptions,
                messageId: typeof persistedMessage.id === 'string' ? persistedMessage.id : undefined,
                sequence: typeof persistedMessage.sequence === 'number' ? persistedMessage.sequence : undefined,
              });
              onRealtimeMessagePersisted?.(
                'user',
                typeof persistedMessage.sequence === 'number' ? persistedMessage.sequence : undefined
              );
            }

            break;
          }

          if (persistedMessage.role !== 'assistant') {
            break;
          }

          if (!displayContent.length && !hasViewableWebSources(persistedMessage)) {
            removeRealtimeMessageItem(targetConversationId, realtimeOptions);
            onRealtimeMessagePersisted?.(
              'assistant',
              typeof persistedMessage.sequence === 'number' ? persistedMessage.sequence : undefined
            );
            break;
          }

          completeStreamingAssistantMessage(displayContent, targetConversationId, {
            ...realtimeOptions,
            ...(persistedMessage.conversationSources ? { conversationSources: persistedMessage.conversationSources } : {}),
            ...(persistedMessage.webSources ? { webSources: persistedMessage.webSources } : {}),
            ...(['interrupted', 'failed'].includes(jsonData.entryStatus) ? { isIncomplete: true } : {}),
            messageId: typeof persistedMessage.id === 'string' ? persistedMessage.id : undefined,
            sequence: typeof persistedMessage.sequence === 'number' ? persistedMessage.sequence : undefined,
          });
          onRealtimeMessagePersisted?.(
            'assistant',
            typeof persistedMessage.sequence === 'number' ? persistedMessage.sequence : undefined
          );
          break;
        }

      case 'error':
        if (conversationId) {
          addRunFailure(
            conversationId,
            createRunFailureNotice(
              `realtime-${Date.now()}`,
              typeof jsonData.data === 'object' ? jsonData.data : { error: jsonData.data },
            ),
          );
        }

        appendMessage(
          typeof jsonData.data === 'string' ? jsonData.data : 'Realtime session error.',
          'error'
        );
        setConnectionStatus('Error');
        stopRecording();
        closeRef.current();
        break;

      default:
        logger.log(`Unhandled message type: ${jsonData.type}`);
        break;
    }
  }, [
    isLive,
    liveAccept,
    appendMessage,
    appendAudioMessage,
    clearAssistantOutput,
    clearPlayer,
    conversationId,
    completeStreamingAssistantMessage,
    getTextFromContent,
    getRealtimeMessageOptions,
    hasRealtimeMessageMetadata,
    playAudioFromBase64,
    addUserMessage,
    addRunFailure,
    registerRealtimeMessageItem,
    removeRealtimeMessageItem,
    onRealtimeMessagePersisted,
    settings.streamingEnabled,
    settings.showIntermediateMessages,
    settings.showReasoningText,
    settings.showToolInvocations,
    startRecording,
    stopRecording,
    updateStreamingAssistantContentItem,
    updateStreamingAssistantMessage,
    waitForPlaybackCompletion,
  ]);

  const buildRealtimeConfigureMessage = useCallback((): RealtimeConfigureMessage => {
    const payload: RealtimeConfigureMessage['payload'] = {
      useAudio: true,
      ...(sessionModel?.runtime === 'realtime' ? { model: sessionModel.providerModel } : {}),
    };

    if (sessionInstructions?.trim()) {
      payload.instructions = sessionInstructions.trim();
    } else if (settings.realtimeUseCustomInstructions) {
      payload.useUserInstructions = true;
    }

    if (settings.realtimeUseSelectedTools) {
      payload.tools = enabledSettingToolNames(settings.enabledTools).filter(name => !isCodeChatTool(name)).map(name => ({ name }));
    }

    const voice = sessionVoice?.trim() || settings.realtimeVoice?.trim();

    if (voice) {
      payload.voice = voice;
    }

    return {
      type: 'realtime.configure',
      payload,
    };
  }, [
    sessionInstructions,
    sessionModel,
    settings.enabledTools,
    settings.realtimeVoice,
    settings.realtimeUseCustomInstructions,
    settings.realtimeUseSelectedTools,
    sessionVoice,
  ]);

  const onOpen = useCallback(() => {
    setEffectiveModel(undefined);
    resetRealtimeSessionState();
    // Opening a replacement socket is still recovery until its media is ready.
    setConnectionStatus(previous => isLive && previous === 'Reconnecting' ? previous : 'Configuring');
    appendMessage('WebSocket connection opened.', 'info');

    if (isLive && sessionModel && conversationId) {
      liveOpen(sessionModel, conversationId, sessionVoice, data => rawSendRef.current(data),
        () => bufferedAmountRef.current(), () => closeRef.current(), buildRealtimeConfigureMessage().payload.tools,
        sessionInstructions?.trim() || undefined, delegationMode);

      return;
    }

    const configureMessage = buildRealtimeConfigureMessage();

    sendJsonMessageRef.current(configureMessage);
    appendMessage(`Sent ${configureMessage.type}.`, 'sent');
  }, [
    appendMessage,
    buildRealtimeConfigureMessage,
    resetRealtimeSessionState,
    isLive,
    sessionModel,
    conversationId,
    sessionVoice,
    sessionInstructions,
    delegationMode,
    liveOpen
  ]);

  const onClose = useCallback((reason: string) => {
    if (isLive) {
      liveTransportClosed();

      return;
    }

    setEffectiveModel(undefined);
    setConnectionStatus('Disconnected');
    appendMessage(`WebSocket connection closed: ${reason}`, 'info');
    clearPlayer();
    clearAssistantOutput();
    resetRealtimeSessionState();
    stopRecording();
  }, [
    appendMessage,
    clearAssistantOutput,
    clearPlayer,
    resetRealtimeSessionState,
    stopRecording,
    isLive,
    liveTransportClosed
  ]);

  const onError = useCallback((error: { message: string }) => {
    if (isLive) {
      liveStopMedia();

      return;
    }

    appendMessage(`WebSocket error: ${error.message}`, 'error');
    setConnectionStatus('Error');
    clearPlayer();
    stopRecording();
  }, [appendMessage, clearPlayer, stopRecording, isLive, liveStopMedia]);

  const { connect, close, sendJsonMessage, sendBinaryMessage, sendRawMessage, getBufferedAmount } = useWebSocket({
    backendUrl: sessionModel ? new URL(sessionModel.websocketRoute, backendUrl).toString() : backendUrl,
    platform,
    conversationId,
    onOpen,
    onClose,
    onTextMessage: handleTextMessage,
    onBinaryMessage: handleBinaryMessage,
    onError,
  });

  // New-chat activation can start Live in the caller's layout effect.
  // Install this conversation's transport before the first connection.
  useLayoutEffect(() => {
    sendJsonMessageRef.current = sendJsonMessage;
    sendBinaryMessageRef.current = sendBinaryMessage;
    bufferedAmountRef.current = getBufferedAmount;
    rawSendRef.current = sendRawMessage;
    connectRef.current = connect;
    closeRef.current = close;
  }, [sendJsonMessage, sendBinaryMessage, sendRawMessage, getBufferedAmount, connect, close]);

  // During startup a socket can be connecting before Live owns its close callback.
  useEffect(() => () => closeRef.current(), []);

  const sendTextMessage = useCallback((text: string) => {
    if (!text.trim())
      return;

    if (isLive)
      return liveSendText(text);

    const jsonData = { text: text.trim(), platform };

    sendRawMessage(JSON.stringify(jsonData));
    appendMessage(jsonData.text, 'sent');
  }, [platform, sendRawMessage, appendMessage, isLive, liveSendText]);

  const submitToolApprovalDecision = useCallback((approvalRequestId: string, decision: 'approve' | 'reject') => {
    sendRawMessage(JSON.stringify({
      type: 'realtime.tool_approval_decision',
      approvalRequestId,
      decision,
    }));
  }, [sendRawMessage]);

  const endSession = useCallback(() => {
    setEffectiveModel(undefined);
    clearPlayer();

    if (isLive)
      liveClose(); else
      close();

    stopRecording();
    clearAssistantOutput();
    setMessages([]);
    setAudioMessages([]);
    setTranscript('');
    resetRealtimeSessionState();
    setConnectionStatus('Disconnected');
    setActive(false);
  }, [clearAssistantOutput, clearPlayer, close, resetRealtimeSessionState, stopRecording, isLive, liveClose]);

  const startSession = useCallback(() => {
    if (isLive) {
      livePreparePlayback(sessionModel);
      liveBegin(() => connectRef.current());
    }

    setActive(true);
  }, [isLive, sessionModel, livePreparePlayback, liveBegin]);

  const endSessionRef = useRef(endSession);

  endSessionRef.current = endSession;

  const loggedIn = auth.isLoggedIn ?? Boolean(auth.accessToken);

  useEffect(() => {
    if (!loggedIn)
      endSessionRef.current();
  }, [loggedIn]);
  useEffect(() => {
    const end = () => endSessionRef.current();

    window.addEventListener('pagehide', end);

    return () => {
      window.removeEventListener('pagehide', end);
    };
  }, []);

  useEffect(() => {
    if (active && !isLive) {
      connect();
    } else {
      // If not active, ensure cleanup
      // Only call endSession if we're sure we need to close it;
      // but here we rely on user calling endSession or controlling active.
      // If you want automatic cleanup on inactive, you can endSession here.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  return {
    live,
    connectionStatus,
    effectiveModel,
    realtimeSessionId,
    messages,
    audioMessages,
    transcript,
    platform,
    setPlatform,
    sendTextMessage,
    submitToolApprovalDecision,
    endSession,
    startSession
  };
}
