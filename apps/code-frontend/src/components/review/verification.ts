type Check = { status: 'passed' | 'failed' | 'unknown' };

type CheckResult = {
  kind: 'passed' | 'failed' | 'missing' | 'incomplete';
  label: string;
  hint: string;
};

export function verification(checks: readonly Check[]): CheckResult {
  const failed = checks.filter((c) => c.status === 'failed').length;
  const passed = checks.filter((c) => c.status === 'passed').length;
  if (!checks.length)
    return { kind: 'missing', label: 'No check results', hint: 'Run checks to verify this revision.' };
  if (failed)
    return {
      kind: 'failed',
      label: 'Checks failed',
      hint: failed + ' of ' + checks.length + ' failed',
    };
  if (passed !== checks.length)
    return {
      kind: 'incomplete',
      label: 'Checks incomplete',
      hint: checks.length - passed + ' of ' + checks.length + ' unknown. Run checks again.',
    };
  return { kind: 'passed', label: 'Checks passed', hint: '' };
}

const workspaceLabels = {
  passed: 'Workspace checks passed',
  failed: 'Workspace checks failed',
  missing: 'No workspace check results',
  incomplete: 'Workspace checks incomplete',
};

export function workspaceStatus(result: ReturnType<typeof verification>, github: boolean) {
  return github ? workspaceLabels[result.kind] : result.label;
}

export function verificationDetail(
  review: { checks: readonly Check[]; revision: string; truncated?: boolean },
  current: boolean,
  result: ReturnType<typeof verification>,
): string {
  const count = review.checks.length;
  const summary = count + (count === 1 ? ' check' : ' checks');
  const revision = 'Revision ' + review.revision.slice(0, 9);
  if (!current) return revision + ' · ' + summary;
  if (review.truncated) return revision + ' · ' + summary + ' · Review all changes before publishing.';
  return revision + ' · ' + (result.hint || summary);
}

export function failuresFirst<T extends Check>(checks: readonly T[]) {
  return [...checks].sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed'));
}
