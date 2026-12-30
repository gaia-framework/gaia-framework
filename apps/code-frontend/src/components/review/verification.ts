type Check = { status: 'passed' | 'failed' | 'unknown' };

export function verification(checks: readonly Check[]) {
  const failed = checks.filter((c) => c.status === 'failed').length;
  const passed = checks.filter((c) => c.status === 'passed').length;
  if (!checks.length)
    return { kind: 'missing', label: 'No check results', hint: 'Run checks to verify this revision.' };
  if (failed)
    return {
      kind: 'failed',
      label: 'Checks failed',
      hint: failed + ' of ' + checks.length + ' failed. Open Verification to see the output.',
    };
  if (passed !== checks.length)
    return {
      kind: 'incomplete',
      label: 'Checks incomplete',
      hint: 'Some results are unknown. Run checks again.',
    };
  return { kind: 'passed', label: 'Checks passed', hint: '' };
}

export function failuresFirst<T extends Check>(checks: readonly T[]) {
  return [...checks].sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed'));
}
