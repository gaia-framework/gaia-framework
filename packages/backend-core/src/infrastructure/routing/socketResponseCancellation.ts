import type { RoutedSocketInvocationRequest } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { SocketWrapper } from '../../shared/types/SocketWrapper.js';

const lifetimes = new WeakMap<SocketWrapper, AbortSignal>();

// One listener per physical connection. A replacement uses a new lifetime even
// when it authenticates to the same session before the old socket closes.
function connectionLifetime(socket: SocketWrapper) {
  const existing = lifetimes.get(socket);
  if (existing) return existing;
  const controller = new AbortController();
  socket.on('close', () => controller.abort(new Error('Local Agent connection closed')));
  lifetimes.set(socket, controller.signal);
  return controller.signal;
}

export function socketResponseCancellation(request: RoutedSocketInvocationRequest, socket: SocketWrapper) {
  const code = request.action === 'local_agent_code_workspace';
  if (!code && !request.workspaceExpectation) return { responseSignal: request.abortSignal };
  const failedSend = new AbortController();
  const signals = [failedSend.signal];
  if (request.abortSignal) signals.push(request.abortSignal);
  if (code) signals.push(connectionLifetime(socket));
  const responseSignal = AbortSignal.any(signals);
  responseSignal.throwIfAborted();
  return { failedSend, responseSignal };
}
