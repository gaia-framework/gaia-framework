import { v5 as uuidv5 } from 'uuid';

const INVOCATION_NAMESPACE = '59c01f14-9c2a-4e96-9c80-454fd347f598';

export function buildToolInvocationId(runId: string, provider: string, providerToolCallId: string): string {
  const identity = uuidv5(`${runId}:${provider}:${providerToolCallId}`, INVOCATION_NAMESPACE).replaceAll('-', '');

  return `ti_${identity}`;
}

export function buildToolInvocationContentItemId(toolInvocationId: string): string {
  const identity = uuidv5(`content:${toolInvocationId}`, INVOCATION_NAMESPACE).replaceAll('-', '');

  return `gaia_tool_invocation_${identity}`;
}
