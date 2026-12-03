import { useCallback, useContext, useRef } from 'react';
import { AuthContext } from '../contexts/AuthContext';
import logger from '../utils/logger';

interface UseWebSocketProps {
  backendUrl: string;
  platform: string;
  conversationId?: string;
  onOpen: () => void;
  onClose: (reason: string) => void;
  onTextMessage: (data: string) => void;
  onBinaryMessage: (data: ArrayBuffer) => void;
  onError: (error: { message: string }) => void;
}

export function useWebSocket({
  backendUrl,
  platform,
  conversationId,
  onOpen,
  onClose,
  onTextMessage,
  onBinaryMessage,
  onError,
}: UseWebSocketProps) {
  const authorizeSocket = useContext(AuthContext)?.authorizeSocket;
  const authorizationRef = useRef<{ consume(data: string): boolean; dispose(): void } | undefined>(undefined);
  const wsRef = useRef<WebSocket | null>(null);
  const getBufferedAmount = useCallback(() => wsRef.current?.bufferedAmount ?? 0, []);

  const connect = useCallback(() => {
    const existingSocket = wsRef.current;

    if (existingSocket
      && (existingSocket.readyState === WebSocket.CONNECTING
        || existingSocket.readyState === WebSocket.OPEN)) {
      logger.debug('Realtime websocket connect skipped because an active socket already exists.');

      return;
    }

    authorizationRef.current?.dispose();
    const url = new URL(backendUrl);

    if (authorizeSocket)
      url.searchParams.set('authRenewal', '1');

    url.searchParams.set('platform', platform);

    if (conversationId) {
      url.searchParams.set('conversationId', conversationId);
    }

    logger.debug('Opening realtime websocket connection', { url: url.toString() });

    const ws = new WebSocket(url.toString());
    ws.binaryType = 'arraybuffer';
    wsRef.current = ws;
    const authorization = authorizeSocket?.(ws);
    authorizationRef.current = authorization;

    ws.onopen = () => {
      if (wsRef.current !== ws) {
        logger.debug('Ignoring stale realtime websocket open event.');
        ws.close(1000, 'Stale realtime websocket');

        return;
      }

      onOpen();
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws) {
        return;
      }

      if (typeof event.data === 'string') {
        if (!authorization?.consume(event.data))
          onTextMessage(event.data);
      } else {
        onBinaryMessage(event.data);
      }
    };

    ws.onerror = (error: any) => {
      if (wsRef.current !== ws) {
        return;
      }

      void error;

      const stateLabel = ws.readyState === WebSocket.CONNECTING
        ? 'while connecting'
        : ws.readyState === WebSocket.OPEN
          ? 'during an active session'
          : 'after the socket started closing';

      onError({
        message: `WebSocket request failed ${stateLabel}. Check the browser network tab and backend logs for the underlying close reason.`,
      });
    };

    ws.onclose = (event) => {
      authorization?.dispose();

      if (wsRef.current !== ws) {
        logger.debug('Ignoring stale realtime websocket close event.');

        return;
      }

      wsRef.current = null;

      const reason = event.reason?.trim()
        || (event.code ? `Closed with code ${event.code}` : 'Connection closed without a server-supplied reason');

      logger.debug('Realtime websocket closed', {
        code: event.code,
        reason,
        wasClean: event.wasClean,
      });

      onClose(reason);
    };
  }, [
    backendUrl,
    authorizeSocket,
    platform,
    onOpen,
    onClose,
    onTextMessage,
    onBinaryMessage,
    onError,
    conversationId
  ]);

  const close = useCallback(() => {
    authorizationRef.current?.dispose();
    authorizationRef.current = undefined;
    const ws = wsRef.current;

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.close(1000, 'Client disconnecting');
    } else if (ws && ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }

    wsRef.current = null;
  }, []);

  const sendJsonMessage = useCallback((jsonData: any) => {
    const ws = wsRef.current;

    if (ws && ws.readyState === WebSocket.OPEN) {
      const jsonString = JSON.stringify(jsonData);
      ws.send(jsonString);
    }
  }, []);

  const sendBinaryMessage = useCallback((data: Uint8Array) => {
    const ws = wsRef.current;

    if (ws && ws.readyState === WebSocket.OPEN) {
      const payload = new Uint8Array(data.byteLength);
      payload.set(data);
      ws.send(payload.buffer);
    } else {
      logger.error('WebSocket not open, cannot send binary data.');
    }
  }, []);

  const sendRawMessage = useCallback((data: string | Uint8Array) => {
    const ws = wsRef.current;

    if (!ws || ws.readyState !== WebSocket.OPEN)
      throw new Error('Voice connection is not open');

    ws.send(typeof data === 'string' ? data : new Uint8Array(data).buffer);
  }, []);

  return {
    connect,
    close,
    sendJsonMessage,
    sendBinaryMessage,
    sendRawMessage,
    getBufferedAmount,
  };
}
