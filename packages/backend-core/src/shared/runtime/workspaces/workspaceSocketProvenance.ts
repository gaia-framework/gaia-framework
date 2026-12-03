import type { RoutedWorkspaceExpectation } from '../../application/services/routing/RoutedSocketInvocationRouter.js';
import type { SocketWrapper } from '../../types/SocketWrapper.js';
import { SocketAuthorizationError } from '../../types/SocketAuthorizationError.js';

export interface WorkspaceSocketSource {
  readonly workspaceId: string;
  readonly userId: string;
  readonly generation: number;
  readonly parentRunId?: string;
  readonly connectionId: string;
}

/** Source correlation uses only the accepting backend's authenticated socket metadata. */
export function workspaceSocketResponseScope(scope: string, socket?: SocketWrapper): string {
  if (scope !== 'workspace-runner' || socket?.workspaceGeneration === undefined) return scope;
  const source = workspaceSocketSource(socket);
  return JSON.stringify(['workspace-runner', source.workspaceId, source.userId, source.generation, source.connectionId]);
}

export function workspaceSocketSource(socket: SocketWrapper): WorkspaceSocketSource {
  if (socket.route !== 'runner' || !nonempty(socket.runId) || !nonempty(socket.userId) || !nonempty(socket.connectionId)
    || !Number.isSafeInteger(socket.workspaceGeneration) || socket.workspaceGeneration! < 1) rejected();
  return { workspaceId: socket.runId!, userId: socket.userId, generation: socket.workspaceGeneration!,
    connectionId: socket.connectionId, ...(socket.workspaceParentRunId ? { parentRunId: socket.workspaceParentRunId } : {}) };
}

export function assertWorkspaceExpectation(scope: string, targetId: string,
  expectation: RoutedWorkspaceExpectation | undefined, socket?: SocketWrapper): void {
  if (!expectation) return;
  assertWorkspaceExpectationValue(expectation);
  if (scope !== 'workspace-runner' || targetId !== expectation.workspaceId || !socket?.assertAuthorized) rejected();
  assertWorkspaceSource(expectation, workspaceSocketSource(socket));
}

export function assertWorkspaceSource(expectation: RoutedWorkspaceExpectation, source: WorkspaceSocketSource | undefined): void {
  assertWorkspaceExpectationValue(expectation);
  if (source?.workspaceId !== expectation.workspaceId || source.userId !== expectation.userId
    || source.generation !== expectation.generation || source.parentRunId !== expectation.parentRunId
    || !nonempty(source.connectionId)) rejected();
}

export function assertWorkspaceExpectationValue(value: unknown): asserts value is RoutedWorkspaceExpectation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) rejected();
  const candidate = value as Record<string, unknown>;
  if (!nonempty(candidate.workspaceId) || !nonempty(candidate.userId) || !nonempty(candidate.parentRunId)
    || !Number.isSafeInteger(candidate.generation) || Number(candidate.generation) < 1) rejected();
}

export function copyWorkspaceExpectation(value: unknown): RoutedWorkspaceExpectation | undefined {
  if (value === undefined) return undefined;
  assertWorkspaceExpectationValue(value);
  return { workspaceId: value.workspaceId, userId: value.userId, parentRunId: value.parentRunId, generation: value.generation };
}

function nonempty(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 256; }

function rejected(): never { throw new SocketAuthorizationError('rejected'); }
