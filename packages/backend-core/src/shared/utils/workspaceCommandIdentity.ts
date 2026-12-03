import { createHash } from 'node:crypto';

export function workspaceCommandId(runId: string, providerToolCallId: string, action: string): string {
  return hash(`${runId}:${providerToolCallId}:${action}`);
}

export function workspaceCommandHash(action: string, payload: unknown): string {
  return hash(JSON.stringify(canonicalize({ action, payload: payload ?? null })));
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== 'object') return value;

  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => [key, canonicalize(item)]));
}
