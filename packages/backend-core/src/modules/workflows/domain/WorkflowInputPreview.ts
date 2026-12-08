import type { NodePlan } from './WorkflowInterpreter.js';

const sensitiveField =
  /pass(word|phrase)?|secret|token|authorization|credential|private.?key|cookie|signature|api.?key/i;

export function boundedPreview(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[Nested value]';
  if (typeof value === 'string') {
    if (/^Bearer\s|-----BEGIN .*PRIVATE KEY|^eyJ[\w-]+\.|[?&](?:sig|token|x-amz-signature)=/i.test(value))
      return '[Redacted]';
    return value.length > 256 ? value.slice(0, 256) + '…' : value;
  }
  if (Array.isArray(value)) return value.slice(0, 12).map((item) => boundedPreview(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 24)
      .map(([key, item]) => [key, sensitiveField.test(key) ? '[Redacted]' : boundedPreview(item, depth + 1)]),
  );
}

export function previewPlan(plan: NodePlan): unknown {
  if (plan.kind === 'effect') {
    // Tool-specific policies control argument disclosure in the operation journal.
    if (plan.effect === 'tool' || plan.effect === 'device')
      return {
        action: plan.input.name ?? plan.input.action,
        fields: Object.keys((plan.input.arguments as object) ?? {}),
      };
    return boundedPreview(plan.input);
  }
  if (plan.kind === 'children') return boundedPreview(plan.plan);
  if ('output' in plan) return boundedPreview(plan.output);
  if (plan.kind === 'timer') return { delayMs: plan.delayMs };
  return { prompt: boundedPreview(plan.prompt), timeoutMs: plan.timeoutMs };
}
