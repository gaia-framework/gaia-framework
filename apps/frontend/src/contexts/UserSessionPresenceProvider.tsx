import React, { useEffect, useEffectEvent, useRef } from 'react';
import { useAuth, useUserSessionChannel } from '../hooks';
import { useConversation } from '../hooks/useConversation';
import logger from '../utils/logger';

interface UserSessionPresenceProviderProps {
  children: React.ReactNode;
}

type WebPresenceAppState = 'foreground' | 'background' | 'inactive';
type WebPresenceVisibilityState = 'visible' | 'hidden' | 'prerender';
type PresenceMessageType = 'presence.hello' | 'presence.update' | 'presence.heartbeat';

const DEVICE_ID_STORAGE_KEY = 'gaia:user-session-device-id';
const HEARTBEAT_INTERVAL_MS = 12_000;
const UPDATE_THROTTLE_MS = 5_000;

const getOrCreateDeviceId = (): string => {
  if (typeof window === 'undefined') {
    return 'web-device';
  }

  const existingDeviceId = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
  if (existingDeviceId) {
    return existingDeviceId;
  }

  const createdDeviceId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `device-${Date.now()}-${Math.random().toString(16).slice(2)}`;

  window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, createdDeviceId);
  return createdDeviceId;
};

const createSessionId = (): string => (
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `session-${Date.now()}-${Math.random().toString(16).slice(2)}`
);

const getVisibilityState = (): WebPresenceVisibilityState => {
  if (typeof document === 'undefined') {
    return 'hidden';
  }

  if ((document.visibilityState as string) === 'prerender') {
    return 'prerender';
  }

  return document.visibilityState === 'visible' ? 'visible' : 'hidden';
};

const getAppState = (visibilityState: WebPresenceVisibilityState, hasFocus: boolean): WebPresenceAppState => {
  if (visibilityState !== 'visible') {
    return 'background';
  }

  return hasFocus ? 'foreground' : 'inactive';
};

export const UserSessionPresenceProvider: React.FC<UserSessionPresenceProviderProps> = ({ children }) => {
  const { accessToken, useCookies } = useAuth();
  const { connectionGeneration, connectionState, sendMessage, subscribe } = useUserSessionChannel();
  const { activeConversationId } = useConversation();
  const heartbeatTimerRef = useRef<number | null>(null);
  const seqRef = useRef(0);
  const sessionIdRef = useRef(createSessionId());
  const deviceIdRef = useRef<string | null>(null);
  const lastInteractionAtRef = useRef(new Date().toISOString());
  const lastUpdateAtRef = useRef(0);
  const activeConversationIdRef = useRef<string | null>(activeConversationId);
  const visibilityStateRef = useRef<WebPresenceVisibilityState>(getVisibilityState());
  const hasFocusRef = useRef<boolean>(typeof document !== 'undefined' ? document.hasFocus() : false);

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  const clearHeartbeatTimer = () => {
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
  };

  const sendPresenceMessage = useEffectEvent((type: PresenceMessageType, force = false) => {
    if (connectionState !== 'open') {
      return;
    }

    const now = Date.now();
    if (!force && type === 'presence.update' && now - lastUpdateAtRef.current < UPDATE_THROTTLE_MS) {
      return;
    }

    const visibilityState = visibilityStateRef.current;
    const hasFocus = hasFocusRef.current;
    const seq = ++seqRef.current;
    const payload = {
      deviceId: deviceIdRef.current ?? getOrCreateDeviceId(),
      sessionId: sessionIdRef.current,
      platform: 'web' as const,
      clientClass: 'web' as const,
      appState: getAppState(visibilityState, hasFocus),
      activeConversationId: activeConversationIdRef.current,
      visibilityState,
      hasFocus,
      lastInteractionAt: lastInteractionAtRef.current,
      seq,
    };

    sendMessage({ type, payload });
    lastUpdateAtRef.current = now;
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    deviceIdRef.current = getOrCreateDeviceId();
  }, []);

  useEffect(() => {
    if (!accessToken && !useCookies) {
      clearHeartbeatTimer();
      seqRef.current = 0;
      return;
    }
  }, [accessToken, useCookies]);

  useEffect(() => {
    if (!accessToken && !useCookies) {
      return;
    }

    return subscribe((message) => {
      if (message.type === 'error') {
        const payload = message.payload as { message?: string } | undefined;
        logger.warn('User session websocket error message received', payload?.message ?? 'Unknown error');
      }
    });
  }, [accessToken, useCookies, subscribe]);

  useEffect(() => {
    if (!accessToken && !useCookies) {
      clearHeartbeatTimer();
      return;
    }

    if (connectionState !== 'open') {
      clearHeartbeatTimer();
      return;
    }

    sendPresenceMessage('presence.hello', true);

    heartbeatTimerRef.current = window.setInterval(() => {
      if (visibilityStateRef.current === 'visible') {
        sendPresenceMessage('presence.heartbeat', true);
      }
    }, HEARTBEAT_INTERVAL_MS);

    return () => {
      clearHeartbeatTimer();
    };
  }, [accessToken, useCookies, connectionGeneration, connectionState]);

  useEffect(() => {
    if (!accessToken && !useCookies) {
      return;
    }

    sendPresenceMessage('presence.update', true);
  }, [accessToken, useCookies, activeConversationId]);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }

    const updateInteractionTime = () => {
      lastInteractionAtRef.current = new Date().toISOString();
      sendPresenceMessage('presence.update');
    };

    const handleVisibilityChange = () => {
      visibilityStateRef.current = getVisibilityState();
      hasFocusRef.current = document.hasFocus();
      sendPresenceMessage('presence.update', true);
    };

    const handleFocus = () => {
      hasFocusRef.current = true;
      visibilityStateRef.current = getVisibilityState();
      updateInteractionTime();
    };

    const handleBlur = () => {
      hasFocusRef.current = false;
      sendPresenceMessage('presence.update', true);
    };

    const handlePageHide = () => {
      visibilityStateRef.current = 'hidden';
      hasFocusRef.current = false;
      sendPresenceMessage('presence.update', true);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('online', handleFocus);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pointerdown', updateInteractionTime);
    window.addEventListener('keydown', updateInteractionTime);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('online', handleFocus);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pointerdown', updateInteractionTime);
      window.removeEventListener('keydown', updateInteractionTime);
    };
  }, []);

  return <>{children}</>;
};