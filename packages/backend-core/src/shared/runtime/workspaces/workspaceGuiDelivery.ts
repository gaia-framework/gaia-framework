import { z } from 'zod';
import { mayLeaveWorkspaceEffects } from '../../domain/models/workspaces/WorkspaceGuiActivity.js';
import { workspaceCommandHash } from '../../utils/workspaceCommandIdentity.js';
import type { SocketWrapper } from '../../types/SocketWrapper.js';
import type { RoutedSocketInvocationRequest, RoutedSocketScope } from '../../application/services/routing/RoutedSocketInvocationRouter.js';
import type { WorkspaceGuiDeliveryAuthorization, WorkspaceGuiDeliveryRequest } from '../../application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import { WORKSPACE_GUI_INPUT_ACTIONS, WORKSPACE_GUI_OBSERVATION_ACTIONS, isWorkspaceGuiAction,
  isWorkspaceGuiInputAction } from '../../domain/models/workspaces/WorkspaceGuiAction.js';
import { SocketAuthorizationError } from '../../types/SocketAuthorizationError.js';
import { waitForSharedPromise } from '../waitForSharedPromise.js';

/** Older dispatchers cannot unwrap this into an actionable guest GUI command. */
export const WORKSPACE_GUI_DELIVERY_ACTION = '__gaia_workspace_gui_delivery_v1';
const identity = z.string().min(1).max(512);
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const session = z.object({ userId: identity, sessionId: identity,
  authSessionVersion: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), accessExpiresAt: positive }).strict();
const actor = z.discriminatedUnion('kind', [
  z.object({ version: z.literal(1), kind: z.literal('human'), session, viewId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    operationId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict(),
  z.object({ version: z.literal(1), kind: z.literal('run'), runId: identity, providerToolCallId: identity }).strict(),
]);
const dragSample = z.strictObject({ dragId: z.string().regex(/^[a-f0-9]{64}$/), sequence: positive,
  x: z.number().int().min(0).max(1279), y: z.number().int().min(0).max(799), release: z.boolean(),
  buttonEdges: z.array(z.strictObject({ x: z.number().int().min(0).max(1279), y: z.number().int().min(0).max(799) })).max(16).optional() });
const pendingFence = z.strictObject({ commandId: z.string().regex(/^[a-f0-9]{64}$/),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/), action: z.enum(WORKSPACE_GUI_INPUT_ACTIONS) });
const internalInput = (action: string) => action === 'gui_drag_progress' || action === 'gui_fence_pending';
const delivery = z.object({ binding: z.object({ workspaceId: identity, userId: identity, parentRunId: identity, generation: positive }).strict(),
  commandId: identity, action: z.enum([...WORKSPACE_GUI_INPUT_ACTIONS, ...WORKSPACE_GUI_OBSERVATION_ACTIONS, 'gui_drag_progress', 'gui_fence_pending']),
  payload: z.unknown(), actor, expectedEpoch: positive.optional() }).strict().superRefine((value, context) => {
  if (value.action === 'gui_drag' && value.actor.kind !== 'human' && typeof value.payload === 'object' && value.payload !== null && Object.hasOwn(value.payload, 'buttonEdges')
    || value.action === 'gui_drag_progress' && (value.actor.kind !== 'human' || !dragSample.safeParse(value.payload).success)
    || value.action === 'gui_fence_pending' && (value.actor.kind !== 'human' || !pendingFence.safeParse(value.payload).success)
    || !Object.hasOwn(value, 'payload') || (isWorkspaceGuiInputAction(value.action) || internalInput(value.action)) !== (value.expectedEpoch !== undefined)
    || (value.actor.kind === 'human' ? value.actor.session.userId !== value.binding.userId : value.actor.runId !== value.binding.parentRunId)) {
    context.addIssue({ code: 'custom', message: 'GUI delivery binding is invalid' });
  }
});

export function copyWorkspaceGuiDelivery(value: unknown): WorkspaceGuiDeliveryRequest {
  try {
    const parsed = delivery.parse(value), bytes = JSON.stringify(parsed);
    if (Buffer.byteLength(bytes) > 131072) throw new Error('GUI delivery exceeds its byte limit');
    return delivery.parse(JSON.parse(bytes)) as WorkspaceGuiDeliveryRequest;
  } catch { throw new SocketAuthorizationError('rejected'); }
}

export function workspaceGuiInvocation(value: WorkspaceGuiDeliveryRequest,
  options: Pick<RoutedSocketInvocationRequest, 'timeoutMs' | 'abortSignal'>): RoutedSocketInvocationRequest {
  const proof = copyWorkspaceGuiDelivery(value);
  return { timeoutMs: options.timeoutMs, abortSignal: options.abortSignal,
    targetId: proof.binding.workspaceId, action: WORKSPACE_GUI_DELIVERY_ACTION, payload: null,
    idempotencyKey: proof.commandId, replayOnReconnect: proof.action !== 'gui_drag_progress', workspaceExpectation: { ...proof.binding }, workspaceGuiDelivery: proof };
}

/** Every supported GUI action needs the gate, including callers using the generic execute path. */
export function copyWorkspaceGuiInvocation(request: RoutedSocketInvocationRequest,
  scope: RoutedSocketScope | 'default', invocationId = request.idempotencyKey): RoutedSocketInvocationRequest {
  if (request.action !== WORKSPACE_GUI_DELIVERY_ACTION) {
    if (request.workspaceGuiDelivery !== undefined || (scope === 'workspace-runner'
      && (internalInput(request.action) || (isWorkspaceGuiAction(request.action) && request.workspaceExpectation !== undefined) || request.action.startsWith('__gaia_workspace_gui_delivery_')))) {
      throw new SocketAuthorizationError('rejected');
    }
    return request;
  }
  const proof = copyWorkspaceGuiDelivery(request.workspaceGuiDelivery), expected = request.workspaceExpectation;
  if (scope !== 'workspace-runner' || request.payload != null || invocationId !== proof.commandId || !expected
    || request.targetId !== proof.binding.workspaceId || expected.workspaceId !== proof.binding.workspaceId
    || expected.userId !== proof.binding.userId || expected.parentRunId !== proof.binding.parentRunId
    || expected.generation !== proof.binding.generation) throw new SocketAuthorizationError('rejected');
  return { ...request, workspaceGuiDelivery: proof };
}

export function assertWorkspaceGuiSocket(request: RoutedSocketInvocationRequest, socket: SocketWrapper): void {
  if ((request.workspaceGuiDelivery?.actor.kind === 'human' && (socket.workspacePrivateGui !== true
    || request.workspaceGuiDelivery.actor.session.accessExpiresAt <= Date.now()))
    || (socket.workspacePrivateGui === true && (isWorkspaceGuiAction(request.action) || internalInput(request.action)))) throw new SocketAuthorizationError('rejected');
}

/** Admit at the actual socket owner (including Redis re-delivery). A timeout retains the independent SQL hold. */
export async function beginWorkspaceGuiActivity(request: RoutedSocketInvocationRequest, socket: SocketWrapper,
  invocationId: string, authority?: WorkspaceGuiDeliveryAuthorization): Promise<(() => Promise<void>) | undefined> {
  if (!socket.workspacePrivateGui || request.workspaceGuiDelivery?.actor.kind === 'human'
    || request.workspaceGuiDelivery && isWorkspaceGuiInputAction(request.workspaceGuiDelivery.action)
    || request.action === 'command_status' && request.workspaceExpectation
    || request.action === 'workspace_gui_effect_status' && request.workspaceExpectation) return;
  if (!authority?.beginActivity || !authority.settleActivity || !socket.runId || !socket.workspaceParentRunId
    || !socket.workspaceGeneration || request.targetId !== socket.runId) throw new SocketAuthorizationError('unavailable');
  const binding = { workspaceId: socket.runId, userId: socket.userId, parentRunId: socket.workspaceParentRunId,
    generation: socket.workspaceGeneration };
  const { action, payload } = workspaceGuiCommand(request);
  const activity = { operationId: invocationId, action, requestHash: workspaceCommandHash(action, payload) };
  const tracked = await authority.beginActivity(binding, activity);
  if (tracked === false) return;
  if (tracked !== true) throw new SocketAuthorizationError('unavailable');
  if (mayLeaveWorkspaceEffects(action)) return;

  return () => authority.settleActivity!(binding, activity);
}

export function workspaceGuiCommand(request: RoutedSocketInvocationRequest): { action: string; payload: unknown } {
  return request.workspaceGuiDelivery ?? { action: request.action, payload: request.payload };
}

export async function authorizeWorkspaceGuiDelivery(request: RoutedSocketInvocationRequest,
  authorization: WorkspaceGuiDeliveryAuthorization | undefined, deadlineAt: number, ownerMode: 'private' | 'legacy'): Promise<void> {
  if (!request.workspaceGuiDelivery) return;
  if (!authorization) throw new SocketAuthorizationError('rejected');
  request.abortSignal?.throwIfAborted();
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) throw new Error('invocation_deadline_exceeded');
  const deadline = new AbortController(), timer = setTimeout(() => deadline.abort(new SocketAuthorizationError('unavailable')), remaining);
  const signal = request.abortSignal ? AbortSignal.any([request.abortSignal, deadline.signal]) : deadline.signal;
  try {
    await waitForSharedPromise(Promise.resolve().then(() => authorization.authorize(copyWorkspaceGuiDelivery(request.workspaceGuiDelivery), ownerMode)), signal);
    signal.throwIfAborted();
  } catch (error) {
    request.abortSignal?.throwIfAborted();
    throw new SocketAuthorizationError('rejected', { cause: error });
  } finally { clearTimeout(timer); }
}
