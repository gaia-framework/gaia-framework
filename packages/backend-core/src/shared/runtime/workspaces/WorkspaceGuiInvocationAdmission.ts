import { MachineRouteUnavailableError } from '../../domain/errors/MachineRouteUnavailableError.js';
import { workspaceToolCommand } from '../../utils/workspaceToolCommand.js';
import type { RoutedSocketInvocationRequest } from '../../application/services/routing/RoutedSocketInvocationRouter.js';
import { workspaceCommandHash, workspaceCommandId } from '../../utils/workspaceCommandIdentity.js';

export const GUI_ACTIVITY_FRESH_ADMISSION = 'gui_activity_fresh_admission_v1';
export const GUI_CONTROL_NOT_ADMITTED = 'workspace_gui_control_not_admitted';

/** Preserve the existing domain error/HTTP mapping; only private producer custody is added. */
const beforeSendRefusals = new WeakSet<Error>();
export function markWorkspaceGuiControlBeforeSend<T extends Error>(error: T): T {
  beforeSendRefusals.add(error);
  return error;
}

export function isWorkspaceGuiControlBeforeSend(error: unknown): boolean { return error instanceof Error && beforeSendRefusals.has(error); }

/** Minted only after the exact original pending SQL admission was atomically sealed. */
export class WorkspaceGuiControlNotAdmittedError extends Error {
  constructor() {
    super('Workspace GUI control refused the original command before dispatch');
    this.name = 'WorkspaceGuiControlNotAdmittedError';
  }
}
interface FreshClaim {
  checkpointId: string; runId: string; userId: string; providerCallId: string; toolName: string; targetId: string; action: string; requestHash: string;
}
const freshClaims = new WeakMap<object, FreshClaim>();

/** Call only on a newly returned pending-to-executing checkpoint CAS, never a recovered executing call. */
export function freshWorkspaceCommandClaim(checkpointId: string, runId: string, userId: string,
  call: { providerCallId: string; toolName: string; toolArguments: unknown; executionStatus: string }): object | undefined {
  if (call.executionStatus !== 'executing' || !call.toolArguments || typeof call.toolArguments !== 'object'
    || Array.isArray(call.toolArguments)) return undefined;
  const args = call.toolArguments as Record<string, unknown>;
  const command = workspaceToolCommand(call.toolName, args);
  if (typeof args.runId !== 'string' || !command) return undefined;
  const token = Object.freeze({});
  freshClaims.set(token, { checkpointId, runId, userId, providerCallId: call.providerCallId, toolName: call.toolName, targetId: args.runId, action: command.action,
    requestHash: workspaceCommandHash(command.action, command.payload) });

  return token;
}

export function isBoundGuiActivity(request: RoutedSocketInvocationRequest): boolean {
  return request.workspaceExpectation !== undefined && !request.workspaceGuiDelivery
    && request.action !== 'command_status' && request.action !== 'workspace_gui_effect_status';
}

/** A copied/serialized caller label cannot establish fresh original claim custody. */
export function consumeFreshGuiActivityClaim(request: RoutedSocketInvocationRequest): boolean {
  const token = request.workspaceGuiFreshClaim, claim = token && freshClaims.get(token);
  const expected = request.workspaceExpectation;
  if (!token || !claim || !expected || request.action !== claim.action) return false;
  freshClaims.delete(token);

  return expected.workspaceId === request.targetId && expected.parentRunId === claim.runId && expected.userId === claim.userId
    && request.targetId === claim.targetId && request.idempotencyKey === workspaceCommandId(claim.runId, claim.providerCallId, claim.action)
    && workspaceCommandHash(request.action, request.payload) === claim.requestHash;
}

export function guiActivityRoutingHash(request: RoutedSocketInvocationRequest): string {
  return workspaceCommandHash('gui-activity-routing', { targetId: request.targetId, action: request.action,
    payload: request.payload ?? null, workspaceExpectation: request.workspaceExpectation });
}

interface WorkspaceRouteRefusal { workspaceId: string; userId: string; parentRunId?: string }
const beforeCommandRouteRefusals = new WeakMap<Error, WorkspaceRouteRefusal>();
/** Read-only authority provenance; a fresh command claim is still required to prove no effects. */
export function markWorkspaceRouteUnavailableBeforeCommand(error: MachineRouteUnavailableError, source: WorkspaceRouteRefusal): MachineRouteUnavailableError {
  beforeCommandRouteRefusals.set(error, { ...source });
  return error;
}

/** Never unwrap a receipt/recovery error: the same authority reader also runs after effects. */
export function consumeFreshWorkspaceRouteRefusal(error: unknown, token: object | undefined,
  current: { checkpointId: string; runId: string; userId: string; providerCallId: string; toolName: string; toolArguments: unknown }): boolean {
  const source = error instanceof MachineRouteUnavailableError ? beforeCommandRouteRefusals.get(error) : undefined;
  const claim = token && freshClaims.get(token);
  if (!source || !claim || !token) return false;
  freshClaims.delete(token);
  let args = current.toolArguments;
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { return false; } }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  const command = workspaceToolCommand(current.toolName, args as Record<string, unknown>);

  return command !== undefined && source.workspaceId === claim.targetId && source.userId === claim.userId
    && source.parentRunId === claim.runId && current.checkpointId === claim.checkpointId && current.runId === claim.runId
    && current.userId === claim.userId && current.providerCallId === claim.providerCallId && current.toolName === claim.toolName
    && (args as Record<string, unknown>).runId === claim.targetId && command.action === claim.action
    && workspaceCommandHash(command.action, command.payload) === claim.requestHash;
}

/** Rebind the same new claim only after the executor resolves its authenticated canonical arguments. */
export function bindResolvedFreshWorkspaceCommandClaim(token: object | undefined,
  current: { checkpointId: string; runId: string; userId: string; providerCallId: string; toolName: string },
  storedArguments: unknown, resolvedArguments: unknown): void {
  const claim = token && freshClaims.get(token);
  if (!token || !claim) return;
  freshClaims.delete(token);
  if (current.checkpointId !== claim.checkpointId || current.runId !== claim.runId || current.userId !== claim.userId
    || current.providerCallId !== claim.providerCallId || current.toolName !== claim.toolName) return;
  if (!storedArguments || typeof storedArguments !== 'object' || Array.isArray(storedArguments)
    || !resolvedArguments || typeof resolvedArguments !== 'object' || Array.isArray(resolvedArguments)) return;
  const stored = storedArguments as Record<string, unknown>, resolved = resolvedArguments as Record<string, unknown>;
  const original = workspaceToolCommand(current.toolName, stored), command = workspaceToolCommand(current.toolName, resolved);
  if (!original || !command || stored.runId !== claim.targetId || resolved.runId !== claim.targetId
    || original.action !== claim.action || command.action !== claim.action
    || workspaceCommandHash(original.action, original.payload) !== claim.requestHash) return;
  freshClaims.set(token, { ...claim, requestHash: workspaceCommandHash(command.action, command.payload) });
}
