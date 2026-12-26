import type { PendingRunApproval } from '../../core/domain/models/runs/RunApproval.js';
import { requireCode, type CodeApproval } from '../../modules/code/domain/Session.js';
import { isDebugToolName } from './DebugTools.js';

type Call = PendingRunApproval['gatedToolCalls'][number];

// Only a server-projected preview is suitable for the task journal. Never copy
// checkpoints, raw arguments, previous tool output or the proposed file body.
function describe(call: Call) {
  const value = call.displayArguments?.value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const lines: string[] = [];
  for (const key of ['action', 'path', 'revision', 'runtime', 'mode', 'breakpointPath', 'lines', 'label']) {
    const item = value[key];
    if (key === 'lines') {
      if (!Array.isArray(item) || !item.length || !item.every(Number.isSafeInteger)) continue;
    } else if (typeof item !== 'string' || !item) continue;
    const text = JSON.stringify(item);
    lines.push(key + ': ' + (text.length > 512 ? text.slice(0, 512) + '…' : text));
  }
  return lines.join('\n') || undefined;
}

export function projectCodeApproval(pending: PendingRunApproval, debugging: boolean): CodeApproval {
  requireCode(
    pending.status === 'pending' &&
      pending.gatedToolCalls.length &&
      pending.gatedToolCalls.every(
        ({ toolName }) => toolName === 'code_workspace' || (debugging && isDebugToolName(toolName)),
      ),
    'This request cannot be approved in Code.',
    403,
  );
  return {
    id: pending.approvalRequestId,
    summary: pending.summary,
    createdAt: pending.createdAt,
    tools: pending.gatedToolCalls.map((call) => ({
      name: call.toolName,
      summary: call.summary,
      detail: describe(call),
    })),
  };
}
