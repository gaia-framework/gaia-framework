import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useAuth } from '../hooks';
import logger from '../utils/logger';
import { getWebSocketRouteUrl } from '../utils/websocketUtils';
import { UserSessionChannelContext } from './UserSessionChannelContext';
import type { SessionChannelConnectionState, SessionChannelMessage } from './UserSessionChannelContext';

const RETRY_DELAYS_MS = [1000, 2000, 5000];
const AUTH_FAILURE_CLOSE_CODES = new Set([1008, 4001, 4401]);

interface UserSessionChannelProviderProps {
  children: React.ReactNode;
}

export const UserSessionChannelProvider: React.FC<UserSessionChannelProviderProps> = ({ children }) => {
  const { useCookies, authorizeSocket } = useAuth();
  const authorizationRef = useRef<{ consume(data: string): boolean; dispose(): void } | undefined>(undefined);
  const socketRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const listenersRef = useRef(new Set<(message: SessionChannelMessage) => void | Promise<void>>());
  const [connectionState, setConnectionState] = useState<SessionChannelConnectionState>('closed');
  const [connectionGeneration, setConnectionGeneration] = useState(0);

  const clearReconnectTimer = () => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  };

  const closeSocket = (socket: WebSocket | null, reason: string) => {
    authorizationRef.current?.dispose(); authorizationRef.current = undefined;
    if (!socket) {
      return;
    }

    if (socket.readyState < 2) {
      socket.close(1000, reason);
    }
  };

  const publishMessage = useEffectEvent(async (message: SessionChannelMessage) => {
    for (const listener of listenersRef.current) {
      await listener(message);
    }
  });

  useEffect(() => {
    if (!useCookies) {
      clearReconnectTimer();
      closeSocket(socketRef.current, 'Session channel disabled');
      socketRef.current = null;
      reconnectAttemptRef.current = 0;
      setConnectionState('closed');
      return;
    }

    let unmounted = false;

    const connectSocket = () => {
      if (unmounted) {
        return;
      }

      clearReconnectTimer();
      setConnectionState('connecting');

      const url = new URL(getWebSocketRouteUrl('session'));
      url.searchParams.set('platform', 'web');
      if (authorizeSocket) url.searchParams.set('authRenewal', '1');
      const socket = new WebSocket(url.toString());
      socketRef.current = socket;
      const authorization = authorizeSocket?.(socket);
      authorizationRef.current = authorization;

      socket.onopen = () => {
        if (unmounted || socketRef.current !== socket) {
          closeSocket(socket, 'Stale session channel socket');
          return;
        }

        reconnectAttemptRef.current = 0;
        setConnectionState('open');
        setConnectionGeneration((current) => current + 1);
      };

      socket.onmessage = (event) => {
        if (socketRef.current !== socket || typeof event.data !== 'string') {
          return;
        }

        if (authorization?.consume(event.data)) return;
        try {
          const parsedMessage = JSON.parse(event.data) as SessionChannelMessage;
          void publishMessage(parsedMessage);
        } catch {
          logger.debug('Ignoring non-JSON session websocket message');
        }
      };

      socket.onerror = (error) => {
        if (socketRef.current !== socket) {
          return;
        }

        logger.warn('User session websocket error', error);
      };

      socket.onclose = (event) => {
        authorization?.dispose();
        if (socketRef.current !== socket) {
          return;
        }

        socketRef.current = null;
        setConnectionState('closed');

        if (unmounted || reconnectTimerRef.current !== null) {
          return;
        }

        if (AUTH_FAILURE_CLOSE_CODES.has(event.code)) {
          logger.warn('User session websocket closed without retry because authentication failed', {
            code: event.code,
            reason: event.reason || null,
          });
          return;
        }

        const retryDelayMs = RETRY_DELAYS_MS[Math.min(reconnectAttemptRef.current, RETRY_DELAYS_MS.length - 1)];
        reconnectTimerRef.current = window.setTimeout(() => {
          reconnectTimerRef.current = null;
          reconnectAttemptRef.current += 1;
          connectSocket();
        }, retryDelayMs);
      };
    };

    connectSocket();

    return () => {
      unmounted = true;
      clearReconnectTimer();
      const socket = socketRef.current;
      socketRef.current = null;
      setConnectionState('closed');
      closeSocket(socket, 'Session channel provider unmounted');
    };
  }, [useCookies, authorizeSocket]);

  const sendMessage = useCallback((message: Record<string, unknown>) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return false;
    }

    socket.send(JSON.stringify(message));
    return true;
  }, []);

  const contextValue = useMemo(() => ({
    connectionState,
    connectionGeneration,
    sendMessage,
    subscribe(listener: (message: SessionChannelMessage) => void | Promise<void>) {
      listenersRef.current.add(listener);
      return () => {
        listenersRef.current.delete(listener);
      };
    },
  }), [connectionGeneration, connectionState, sendMessage]);

  return (
    <UserSessionChannelContext.Provider value={contextValue}>
      {children}
    </UserSessionChannelContext.Provider>
  );
};
