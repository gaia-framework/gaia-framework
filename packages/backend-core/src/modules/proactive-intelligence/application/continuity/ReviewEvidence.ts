import { z } from 'zod';
import { tracker } from '../../domain/continuity/Tracking.js';

const steps = z.array(z.object({ label: z.string(), done: z.boolean(), detail: z.string() }));
const review = z.object({
  steps: steps.optional(),
  situations: z.array(z.object({ steps: steps.optional() })).optional(),
});

// The spoken summary may omit verification details that the caller asks
// about mid-sentence. Project only validated, provider-backed tracking facts.
export function reviewEvidence(value: unknown) {
  const result = review.safeParse(value);
  if (!result.success) return;
  const { situations, steps: direct } = result.data;
  const entries = direct ?? situations?.flatMap(item => item.steps ?? []) ?? [];
  const releases = new Set<string>();
  for (const step of entries) {
    if (!step.done || !step.detail) continue;
    const check = tracker(step.label);
    if (check?.kind === 'release') releases.add(check.repo + '@' + check.tag);
  }
  if (!releases.size) return;
  return 'Published on GitHub. This does not verify CI results. ' + [...releases].join(', ');
}
