---
title: Evaluating planning and recovery
sidebar_position: 15.3
---

# Evaluating planning and recovery

## Interpreting a briefing

Outcome history is scoped to the signed-in owner, destination and active outcome-learning window. It covers up to 100 visible, unforgotten assignments with completed, uncertain or failed outcomes. Use the sum of the six counts as the sample size. With no observations, show no percentage. An unavailable source or a hidden assignment can reduce the sample.

The following categories are exclusive, in precedence order.

| Field | Evidence |
| --- | --- |
| `reversed` | The latest follow-up found a change. Unavailable evidence alone counts as uncertain. |
| `corrected` | The owner gave feedback. This includes timing and context feedback. |
| `failed` | The assignment failed. |
| `uncertain` | Incomplete evidence, a timer alone or an action whose broader outcome has no independent proof. |
| `confirmed` | All steps finished and at least one required owner confirmation. |
| `verified` | All steps are verified reads or private checks with evidence timestamps. |

For example, a successfully dispatched workflow can still need a separate check of the published artifact. Use the original assignment and its receipt to diagnose it. These counts cannot tell you whether GAIA chose the right objective or whether an alert was useful. Use explicit feedback and the [Insights evaluation](./proactive-intelligence.md) for delivery and forecast questions.

## Shadow evaluation

Stopping follow-up silences future checks. The latest audit still determines whether GAIA may learn from the result or offer the assignment as a routine. A later successful check can restore confidence.

Enable both planning and planning shadow mode to study potential successor plans before exposing them. The scheduler uses the same deterministic successor builder during an existing assignment save. It records a planner version, revision, evidence digest, reason, decision time and counts on the assignment. A shadow decision omits candidate steps. It does not send an extra alert, execute a second plan, train an identity or reserve a write. Unchanged evidence does not generate another candidate. Read these records only through authorized operational tooling. Keep repository names and raw evidence out of metric labels.

## Reproduce local qualification

Build dependencies in the Framework checkout before running package tests. From `packages/backend-core` run

```sh
node --import tsx ../../node_modules/mocha/bin/mocha.js --no-config --timeout 45000 "src/modules/delegation/**/*.test.ts"
```

- `Planning.test.ts` covers current and legacy routines, competing edits, changed goals, expiry, shadow isolation and typed outputs.
- `ContinuityReplay.test.ts` uses eight reproducible orderings over 730 simulated days each. A separate fixture ledger assigns expected results before the tests exercise lookup and suggestion logic. Equal titles must yield clarification even if one device reports later.
- `WorkerRecovery.test.ts`, `Longitudinal.test.ts` and `ReleaseSequence.test.ts` exercise interrupted receipt handling, time jumps, revision fencing and provider responses.
- For PostgreSQL, point `GAIA_ACTIVITY_TEST_POSTGRES` at a disposable database with schema creation rights. The default fixture uses temporary SQLite. The optional package-manager tests need Docker and `GAIA_TEST_RESOLVER_IMAGE` pinned to the local resolver image digest.
- Run `yarn openapi:check` and `yarn test:sdks` at the repository root. A compiled candidate must reject stale and invalid changes and preserve the previous API shape when planning is unavailable.

For a private release rehearsal, verify every intended repository and version independently at the provider. Record the exact commit, release ID, downstream lockfile and branch synchronization. Check source access again after a disconnect. Inject duplicate approval, interrupted worker and stale-head scenarios separately. A successful synthetic replay measures these invariants only. Evaluate language accuracy and delivery effectiveness on held-out observations with separate counts for abstentions, failures and unavailable outcomes.
