import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { VoiceDelegationMode } from '@gaia-framework/browser-sdk';
import { useLocation } from 'react-router-dom';
import { useConversation } from './useConversation';
import useModels from './useModels';
import { useVoiceChat } from './useVoiceChat';
import { voiceCallCoordinator } from '../services/voice/VoiceCallCoordinator';

type Options = Omit<Parameters<typeof useVoiceChat>[0], 'isActive' | 'conversationId'> & {
  conversationId?: string | null;
  visible?: boolean;
  pinned?: boolean;
  assistantId?: string;
  onConversationCreated?: (id: string) => void;
  onNewChat?: () => void;
};

/** Live may continue in the app shell only after admission pins its original conversation. */
export function useConversationVoiceCall({
  conversationId, assistantId, visible = true, pinned = false, onConversationCreated, onNewChat, ...options
}: Options) {
  const location = useLocation();
  const { addConversation, setActiveConversation, conversations, currentConversation } = useConversation();
  const { selectedModel } = useModels();
  const [delegationMode, setDelegationMode] = useState<VoiceDelegationMode>();
  const voice = useVoiceChat({ ...options, delegationMode, conversationId: conversationId ?? undefined, isActive: false });
  const { startSession } = voice;
  const [preparing, setPreparing] = useState(false);
  const [connectError, setConnectError] = useState<string>();
  const attempt = useRef<{ targetId?: string } | null>(null);
  const owner = useRef<object>({});
  const previous = useRef({ key: location.key, pathname: location.pathname });
  const endSession = useRef(voice.endSession);
  endSession.current = voice.endSession;

  useLayoutEffect(() => {
    if (voice.connectionStatus !== 'Disconnected') return;
    // Expiry and terminal errors can leave the inline history open without
    // running the End Call handler. Let that history play saved audio.
    voiceCallCoordinator.release(owner.current);
    setDelegationMode(undefined);
  }, [voice.connectionStatus]);

  const disconnect = useCallback(() => {
    setDelegationMode(undefined);
    voiceCallCoordinator.release(owner.current);
    attempt.current = null;
    setPreparing(false);
    setConnectError(undefined);
    endSession.current();
  }, []);

  // Close the owning call on an in-place privacy change. Navigation or a
  // background list refresh is not consent to rebind it to another chat.
  const current = conversations?.find(item => item.id === conversationId)
    ?? (currentConversation?.id === conversationId ? currentConversation : undefined);
  const policy = current && (current.fresh ? 'fresh' : current.workUpdates ?? 'inherit');
  const policyAtStart = useRef<{ id: string; policy: string } | undefined>(undefined);
  useLayoutEffect(() => {
    if (voice.connectionStatus === 'Disconnected') {
      policyAtStart.current = undefined;
      return;
    }
    if (!conversationId || !policy) return;
    const prior = policyAtStart.current;
    if (!prior) policyAtStart.current = { id: conversationId, policy };
    else if (prior.id === conversationId && prior.policy !== policy) {
      policyAtStart.current = undefined;
      disconnect();
    }
  }, [conversationId, policy, voice.connectionStatus, disconnect]);

  useLayoutEffect(() => {
    voiceCallCoordinator.setInput(
      owner.current,
      visible && conversationId && options.sessionModel?.runtime === 'live'
        && options.sessionModel.capabilities?.textContext !== false
        && voice.connectionStatus !== 'Disconnected' ? {
        conversationId,
        sessionId: voice.live.sessionId,
        ready: voice.connectionStatus === 'Ready',
        sendText: voice.live.sendText
      } : undefined,
      conversationId ?? undefined
    );
  }, [
    visible,
    conversationId,
    options.sessionModel?.runtime,
    options.sessionModel?.capabilities?.textContext,
    voice.connectionStatus,
    voice.live.sessionId,
    voice.live.sendText
  ]);

  useLayoutEffect(() => {
    const changed = previous.current.pathname !== location.pathname
      || (location.pathname === '/' && !location.hash && previous.current.key !== location.key);
    previous.current = { key: location.key, pathname: location.pathname };
    const targetId = attempt.current?.targetId;
    const activatingCreatedConversation = targetId && location.pathname === `/conversations/${targetId}`;

    const retained = pinned && options.sessionModel?.runtime === 'live' && !!conversationId;
    if (!visible || (changed && !activatingCreatedConversation && !retained)) {
      // New Chat from the blank page starts a fresh draft without changing IDs.
      if (changed && !conversationId) onNewChat?.();
      disconnect();

      return;
    }
    // Wait until the hook and its WebSocket callbacks render with the new ID.
    if (activatingCreatedConversation && conversationId === targetId) {
      attempt.current = null;
      setPreparing(false);
      startSession();
    }
  }, [location.key, location.pathname, location.hash, conversationId, visible, pinned, options.sessionModel?.runtime,
    preparing, disconnect, startSession, onNewChat]);

  useLayoutEffect(() => () => {
    voiceCallCoordinator.release(owner.current);
    attempt.current = null;
    endSession.current();
  }, []);

  const connect = async () => {
    if (!visible || attempt.current)
      return;

    voiceCallCoordinator.acquire(owner.current, disconnect);

    if (options.sessionModel?.runtime === 'live')
      voice.live.preparePlayback(options.sessionModel);

    setConnectError(undefined);

    if (conversationId) {
      startSession();

      return;
    }

    const request: { targetId?: string } = {};
    attempt.current = request;
    setPreparing(true);

    try {
      // Defer navigation until this request is still owned by the current page.
      const id = await addConversation('Voice Call', selectedModel, undefined, assistantId, { activate: false });

      if (attempt.current !== request)
        return;

      request.targetId = id;
      onConversationCreated?.(id);

      await setActiveConversation(id);
    } catch {
      if (attempt.current !== request)
        return;

      attempt.current = null;
      voiceCallCoordinator.release(owner.current);
      setPreparing(false);
      setConnectError('Unable to start the voice call. Please try again.');
    }
  };

  return {
    ...voice,
    delegationMode,
    setDelegationMode,
    connect,
    disconnect,
    preparing,
    connectError
  };
}
