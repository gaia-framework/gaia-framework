# Web answer review policies

These are domain policies; provider dispatch and persistence remain outside this folder.

- `audit/` owns exact claim/evidence spans, assessment, publication checks and revision feedback.
- `candidate/` builds candidate context and selects final answers or permitted continuations, with its review instructions alongside the policy.
- The root retains shared grounding, evidence-answer projection and provider-independent review-output schemas used across those stages.

Keep policy regression tests beside their implementations. The assessment acceptance
test is an offline domain-policy scenario, not a paid provider or live backend test.
