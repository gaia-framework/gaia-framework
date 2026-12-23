import { createHash } from 'node:crypto';
import type { ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';

export const MAX_ACTION_FRAME_BYTES = 16 * 1024 * 1024;
export class ActionFrameTooLargeError extends Error {
  constructor() { super('Invalid isolated action frame: size limit exceeded'); }
}
export interface ActionBinding { workspaceId: string; generation: number }
export interface ExecuteFrame {
  version: 1; kind: 'execute'; binding: ActionBinding; request: ActionRequest;
  workingDirectory: string; unlimitedCommand: boolean; digest: string;
}
export type WorkloadFrame =
  | { version: 1; kind: 'output'; id: string; stream: 'stdout' | 'stderr'; bytes: string }
  | { version: 1; kind: 'result'; response: ActionResponse; workingDirectory: string };
export interface CancelFrame { version: 1; kind: 'cancel'; id: string }

export function actionDigest(frame: Omit<ExecuteFrame, 'digest'>): string {
  return createHash('sha256').update(JSON.stringify(frame)).digest('hex');
}

export function parseExecute(value: unknown): ExecuteFrame {
  const frame = object(value, ['version', 'kind', 'binding', 'request', 'workingDirectory', 'unlimitedCommand', 'digest']);
  assert(frame.version === 1 && frame.kind === 'execute');
  const binding = object(frame.binding, ['workspaceId', 'generation']);
  assert(identity(binding.workspaceId) && Number.isSafeInteger(binding.generation) && Number(binding.generation) > 0);
  const request = parseRequest(frame.request);
  assert(directory(frame.workingDirectory) && typeof frame.unlimitedCommand === 'boolean');
  const result: ExecuteFrame = {
    version: 1, kind: 'execute', binding: binding as unknown as ActionBinding, request,
    workingDirectory: frame.workingDirectory as string, unlimitedCommand: frame.unlimitedCommand,
    digest: String(frame.digest)
  };
  const { digest, ...contents } = result;
  assert(/^[a-f0-9]{64}$/.test(digest) && actionDigest(contents) === digest);

  return result;
}

export function parseCancel(value: unknown): CancelFrame {
  const frame = object(value, ['version', 'kind', 'id']);
  assert(frame.version === 1 && frame.kind === 'cancel' && identity(frame.id));
  return frame as unknown as CancelFrame;
}

export function parseWorkloadFrame(value: unknown): WorkloadFrame {
  assert(value !== null && typeof value === 'object' && 'kind' in value);
  return value.kind === 'output' ? parseOutput(value) : parseResult(value);
}

function parseOutput(value: unknown): Extract<WorkloadFrame, { kind: 'output' }> {
  const frame = object(value, ['version', 'kind', 'id', 'stream', 'bytes']);
  assert(frame.version === 1 && identity(frame.id) && ['stdout', 'stderr'].includes(String(frame.stream)));
  assert(typeof frame.bytes === 'string' && frame.bytes.length <= 90_000
    && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(frame.bytes));
  return frame as unknown as Extract<WorkloadFrame, { kind: 'output' }>;
}

function parseResult(value: unknown): Extract<WorkloadFrame, { kind: 'result' }> {
  const frame = object(value, ['version', 'kind', 'response', 'workingDirectory']);
  assert(frame.version === 1 && frame.kind === 'result' && directory(frame.workingDirectory));
  const response = object(frame.response, ['id', 'action', 'success', 'payload', 'error']);
  assert(identity(response.id) && action(response.action) && typeof response.success === 'boolean');
  assert(response.error === undefined || typeof response.error === 'string' && response.error.length <= 8192);
  return frame as unknown as Extract<WorkloadFrame, { kind: 'result' }>;
}

export function encodeFrame(frame: ExecuteFrame | CancelFrame | WorkloadFrame): Buffer {
  const bytes = Buffer.from(JSON.stringify(frame) + '\n');
  if (bytes.length > MAX_ACTION_FRAME_BYTES) throw new ActionFrameTooLargeError();
  return bytes;
}

/** Decode untrusted bytes with a bound on both incomplete and completed frames. */
export class ActionFrameDecoder {
  private pending = Buffer.allocUnsafe(4096);
  private length = 0;

  push(bytes: Buffer, receive: (frame: unknown) => void): void {
    let offset = 0;
    while (offset < bytes.length) {
      const newline = bytes.indexOf(10, offset);
      const end = newline < 0 ? bytes.length : newline;
      assert(this.length + end - offset < MAX_ACTION_FRAME_BYTES);
      const required = this.length + end - offset;
      if (required > this.pending.length) {
        const next = Buffer.allocUnsafe(Math.min(MAX_ACTION_FRAME_BYTES, Math.max(required, this.pending.length * 2)));
        this.pending.copy(next, 0, 0, this.length);
        this.pending = next;
      }
      bytes.copy(this.pending, this.length, offset, end);
      this.length = required;
      if (newline < 0) return;
      let value: unknown;
      try { value = JSON.parse(this.pending.toString('utf8', 0, this.length)); } catch { throw new Error('Invalid isolated action frame'); }
      this.length = 0;
      receive(value);
      offset = newline + 1;
    }
  }
}

function parseRequest(value: unknown): ActionRequest {
  const request = object(value, ['id', 'action', 'payload']);
  assert(identity(request.id) && action(request.action));
  return request as unknown as ActionRequest;
}

function object(value: unknown, keys: string[]): Record<string, unknown> {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value));
  assert(Object.keys(value).every(key => keys.includes(key)));
  return value as Record<string, unknown>;
}

function identity(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 512 && !containsControlCharacters(value); }

function action(value: unknown): value is string { return typeof value === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(value); }

export function directory(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && !value.startsWith('/') && !value.includes('\\') && !containsControlCharacters(value)
    && (value === '.' || value.split('/').every(part => part.length > 0 && part !== '..' && part !== '.'));
}

export function containsControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function assert(condition: unknown): asserts condition { if (!condition) throw new Error('Invalid isolated action frame'); }
