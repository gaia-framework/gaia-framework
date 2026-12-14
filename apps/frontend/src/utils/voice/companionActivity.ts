import type { Activity } from './companionDirection';

type TaskEvent = {
  type?: string;
  payload?: { toolInvocation?: { status?: string; functionName?: string } };
};

function terminal(status: unknown) {
  if (status === 'completed' || status === 'failed' || status === 'cancelled') return status;
}

/** Render reported lifecycle events only. Tool results, approvals and captions are
 * separate channels. An invocation finishing is not the entire run succeeding. */
export function companionActivity(kind: string, payload: { status?: unknown; event?: unknown }): Activity | undefined {
  if (kind === 'voice.task.associated') return 'working';
  if (kind === 'voice.task.result') return terminal(payload.status);
  if (kind !== 'voice.task.event') return;
  const event = payload.event as TaskEvent | undefined;
  if (event?.type === 'approval.required') return 'approval';
  if (event?.type === 'run.completed') return 'completed';
  if (event?.type === 'run.failed') return 'failed';
  if (event?.type === 'run.cancelled') return 'cancelled';
  if (event?.type !== 'message.tool_invocation.updated') return;
  return toolActivity(event.payload?.toolInvocation);
}

export function toolActivity(tool?: { status?: string; functionName?: string }): 'approval' | 'researching' | 'tool' | undefined {
  if (tool?.status === 'requires_approval') return 'approval';
  if (tool?.status !== 'executing' && tool?.status !== 'started') return;
  return ['web_search', 'web_find', 'web_open', 'web_follow_link'].includes(tool.functionName ?? '') ? 'researching' : 'tool';
}
