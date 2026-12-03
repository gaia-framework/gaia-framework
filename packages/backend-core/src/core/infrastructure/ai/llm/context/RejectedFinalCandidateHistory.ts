export interface RejectedFinalCandidatePair<T> {
  readonly candidate: T;
  readonly feedback: T;
  readonly candidateJson: string;
  readonly feedbackJson: string;
}

/** Retire only a known unchanged rejected pair; never infer eligibility from message prose. */
export function appendRejectedFinalCandidateCorrection<T>(history: readonly T[], feedback: T,
  previous: RejectedFinalCandidatePair<T> | undefined, eligible: boolean): { history: T[]; pair?: RejectedFinalCandidatePair<T> } {
  const candidate = history.at(-1);
  const pair = eligible && candidate !== undefined ? snapshotPair(candidate, feedback) : undefined;
  const retained = pair ? retireRejectedFinalCandidatePair(history, previous) : [...history];

  return { history: [...retained, feedback], ...(pair ? { pair } : {}) };
}

/** Call only after admitting a new tool turn or rejecting the newer candidate; retain that whole newest message. */
export function retireRejectedFinalCandidatePair<T>(history: readonly T[], previous: RejectedFinalCandidatePair<T> | undefined): T[] {
  return unchangedTailPair(history, previous) ? [...history.slice(0, -3), history.at(-1)!] : [...history];
}

function snapshotPair<T>(candidate: T, feedback: T): RejectedFinalCandidatePair<T> | undefined {
  try {
    const candidateJson = JSON.stringify(candidate);
    const feedbackJson = JSON.stringify(feedback);

    if (typeof candidateJson !== 'string' || typeof feedbackJson !== 'string') return undefined;

    return { candidate, feedback, candidateJson, feedbackJson };
  } catch { return undefined; }
}

function unchangedTailPair<T>(history: readonly T[], previous: RejectedFinalCandidatePair<T> | undefined): boolean {
  if (!previous || history.at(-3) !== previous.candidate || history.at(-2) !== previous.feedback) return false;

  try {
    return JSON.stringify(previous.candidate) === previous.candidateJson
      && JSON.stringify(previous.feedback) === previous.feedbackJson;
  } catch { return false; }
}
