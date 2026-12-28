import type { PendingRunApproval } from '../../../core/domain/models/runs/RunApproval.js';
import { requireCode, type CodeApproval } from '../../../modules/code/domain/Session.js';
import { isDebugToolName } from '../workspace/DebugTools.js';
import type { ToolApprovalPolicy } from '../../../core/domain/services/runs/RunApprovalService.js';
import type { SessionPermissions } from '../../../modules/code/domain/Session.js';

export function sessionTools(
  configured: string[] | undefined,
  debugAvailable: boolean,
  policy: (name: string) => ToolApprovalPolicy | undefined,
) {
  if (!Array.isArray(configured)) return [];
  return [...new Set(configured)].filter((name) => {
    if (typeof name !== 'string') return false;
    if (name !== 'code_workspace' && !(debugAvailable && isDebugToolName(name))) return false;
    const rule = policy(name);
    return rule?.mode === 'always' && !rule.mandatory && !rule.mandatoryWhen;
  });
}

export function sessionPermissions(input: unknown): SessionPermissions | undefined {
  if (input === undefined) return undefined;
  requireCode(input && typeof input === 'object' && !Array.isArray(input), 'Invalid session permissions');
  const { debug, autoApprove } = input as Record<string, unknown>;
  requireCode(typeof debug === 'boolean' && typeof autoApprove === 'boolean', 'Invalid session permissions');
  return debug || autoApprove ? { debug, autoApprove } : undefined;
}

type Call = PendingRunApproval['gatedToolCalls'][number];

// Only a server-projected preview is suitable for the task journal. Never copy
// checkpoints, raw arguments, previous tool output or the proposed file body.
function describe(call: Call) {
  const value = call.displayArguments?.value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const lines: string[] = [];
  for (const key of ['action', 'path', 'revision', 'runtime', 'mode', 'breakpointPath', 'lines', 'label', 'op']) {
    const item = value[key];
    if (key === 'lines') {
      if (!Array.isArray(item) || !item.length || !item.every(Number.isSafeInteger)) continue;
    } else if (typeof item !== 'string' || !item) continue;
    if (key === 'revision' && call.toolName === 'code_workspace' &&
      typeof item === 'string' && /^(agent|proposal):/.test(item)) {
      // The opaque receipt is useful only to the lead's tool call. The person
      // deciding needs the operation and target, including during spoken review.
      lines.push('Apply a proposed agent edit');
      continue;
    }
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
        ({ toolName }) => toolName === 'code_workspace' || toolName === 'code_browser' || (debugging && isDebugToolName(toolName)),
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
