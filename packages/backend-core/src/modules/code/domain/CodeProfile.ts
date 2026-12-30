/** Server-only policy. Never merge user-provided Run settings into this projection. */
export const codeProfile = Object.freeze({
  id: 'gaia.code',
  version: 1,
  target: 'calendar',
  branch: 'develop',
  tool: 'codePilot',
  functionName: 'calendar_checkout',
});

export interface CodePolicy {
  enabled: boolean;
  entitled: boolean;
  durable: boolean;
  model: string;
  availableModels: readonly string[];
  // Installation, account, session and executor must each grant the function.
  grants: {
    installation: readonly string[];
    account: readonly string[];
    session: readonly string[];
    executor: readonly string[];
  };
}

export function authorizeCode(policy: CodePolicy, target: string, version: number) {
  if (
    !policy.enabled ||
    !policy.entitled ||
    !policy.durable ||
    target !== codeProfile.target ||
    version !== codeProfile.version ||
    !policy.availableModels.includes(policy.model)
  )
    throw new Error('Code unavailable');
  for (const scope of ['installation', 'account', 'session', 'executor'] as const) {
    if (!policy.grants[scope]?.includes(codeProfile.functionName)) throw new Error('Tool unavailable');
  }
  return {
    model: policy.model,
    tools: [{ name: codeProfile.tool }],
    execution: { durable: true, maxToolCallRounds: 6 },
  };
}

export interface CodeReview {
  revision: string;
  base: string;
  diff: string;
  truncated: boolean;
  checks: { name: string; output: string; status: string }[];
}

/** Permission to publish is never inferred from a check or a review. */
export function canReviewRevision(review: CodeReview | undefined, currentRevision: string) {
  return (
    !!review &&
    review.revision === currentRevision &&
    !review.truncated &&
    review.checks.length > 0 &&
    review.checks.every((check) => check.status === 'passed')
  );
}
