---
title: Contextual planning and conversation controls
---

# Contextual planning and conversation controls

Use **Insights → Goals & learning → Plan my time** to compare a change or choose a next step.
Use **Activity** to review evidence from previous assignments before changing a draft.
These features use the existing Insights and Activity services. They require no new scheduler, model or notification channel.

## Choose when to discuss work

| Conversation | Personalization | How work enters the conversation |
| --- | --- | --- |
| Regular, follow settings | Existing memory and identity choices | Ask about relevant work or receive an already authorized spoken offer |
| Regular, only when I ask | Existing memory and identity choices | Ask a direct question or follow up on the same topic. Automatic work offers are suppressed |
| Fresh | No cross-chat memory, Adaptive Identity or learning from the chat | Describe the tasks in this chat. No retrieval of saved goals, work history or private forecasts |

Set `workUpdates` to `on_request` or `inherit` on conversation creation or update. Omission on an update preserves the value. Fresh takes precedence. Older conversations default to `inherit`. Clients can check `workUpdatesSupported` on `GET /memories/chat-default` before displaying the choice. It does not change push notifications, scheduled reminders, background tasks or their approval boundaries. In **Only when I ask**, GAIA omits automatically suggested upcoming commitments and unsolicited work briefings. A direct question can still retrieve eligible commitments. Existing calls recheck the conversation policy. Start a new call after a change to establish fresh context.

## How estimates work

The owner and destination come from authenticated context. Projects and named Assistants have separate scopes. Planning uses the selected work schedule and time zone, eligible calendar coverage, travel buffers, verified dependencies, remaining steps and confirmed commitments. Enable planning under Insights with the existing `proactiveIntelligence` deployment policy and the account's planning preference. If planning is unavailable, check pause, shadow mode, destination access and `contextualPlanning` on the continuity response.

* You can give a duration or an end time within the next 24 hours. Enter the end time in your planning time zone. Choose another time if the clock skips or repeats that minute.
* The next step must fit **one uninterrupted opening starting now**. A 20-minute budget with a meeting in 10 minutes gives at most 10 minutes. The end of a shift can shorten it further.
* A milestone's own estimate wins. Next comes a matched median from eligible owner reports, then configured preparation time. Wall time waiting for an external service is not hands-on effort.
* Earlier deadlines are protected. Equal deadlines consider explicit priorities, eligible Insights ranking and duration. A currently blocked step is never treated as completed.
* `no_fit` means no eligible first step fits the current window. `uncertain` means coverage is insufficient. Display limitations even on a recommendation, particularly when no calendar is selected. Reread after a change or a long pause. No time is reserved.
* A comparison runs the ordinary forecast algorithm twice on separate copies of the same data. A forecast may divide work across multiple intervals. The horizon is six weeks. A simulated target, start, unavailable interval, dependency clearance, milestone duration or ordering is a single assumption. Compare the current forecast with the proposed one and check affected goals.

Moving a goal target in a preview keeps any independently confirmed commitment at its original time. If the two deadlines originally coincided, the preview reserves time for that commitment separately once they diverge. A commitment that coincides with the new goal target is counted once.

A comparison does not update milestones, confirmations, grants, reminders, the user's review checkpoint or an external provider. A question in a chat can still be part of its transcript. Estimates are not evidence of a commitment. To adopt a change, review the current goal, confirm the actual date and save through the existing editor. A linked calendar meeting or promise has its own update path.

## HTTP and SDK

All paths are relative to `/api/v1`. Read `GET /me/insights/continuity` for the destination and use its `revision` for both POST requests. Pass the same `projectId` and `assistantId` on the read and the calculation when applicable. Times are UTC ISO strings. Convert using the owner's planning zone, including daylight-saving ambiguities.

```ts
// client is an authenticated GaiaFrameworkClient from the browser or Node SDK.
const scope = {};
const state = await client.insights.continuity(scope);
if (state.contextualPlanning) {
  const common = { ...scope, revision: state.revision };
  const next = await client.insights.recommendNextAction({ ...common, availableMinutes: 20 });
  console.log(next.status, next.recommendation, next.limitations);
  const goal = state.goals.find(g => g.state === 'active' && g.steps.some(s => !s.done));
  if (goal) {
    const step = goal.steps.findIndex(s => !s.done) + 1;
    const forecast = await client.insights.comparePlanningScenario({
      ...common, goalId: goal.id, scenario: { type: 'effort', step, minutes: 45 },
    });
    console.log(forecast.current, forecast.proposed, forecast.affected, forecast.limitations);
  }
}
```

| Read-only POST | Input in addition to scope and revision |
| --- | --- |
| `/me/insights/planning/next` | Optional `goalId` and either `availableMinutes` (1–1440) or `availableUntil` within the next day |
| `/me/insights/planning/scenario` | `goalId` and a single `scenario` from the table below |
| `/me/delegations/advice` | Use the Activity continuity revision and exactly one of `steps`, `routineId` or `assignmentId` |

| Scenario type | Arguments |
| --- | --- |
| `target` | `targetAt` |
| `delay_start` | `startAt` |
| `busy` | `startAt` and a later `endAt` |
| `dependency` | `availableAt` for pending tracked prerequisites with remaining manual work |
| `effort` | One-based `step` in the original goal and `minutes` |
| `prioritize` | `beforeGoalId` of another active goal with a forecast start |

A 400 means the requested assumption or time is invalid. A 404 can indicate a missing goal or revoked access. On 409, reread the destination and have the user review changed inputs. Cancel pending requests and discard the displayed result when the scope or revision changes.

In conversation, `review_situations` can resolve a budget against the current revision in one read. For a comparison, pass a goal ID and revision with `focus: scenario`, or supply `goalTitle` for an exact, unique match within the current scope. If several goals match, ask the owner to clarify using their titles. A time budget always uses the current schedule. If a tool request also includes a hypothetical change, the response identifies the baseline under `currentScheduleOnly` and sets `comparisonCalculated` to `false`. Ask for the comparison separately. If a budget names a goal, resolve its ID first to avoid broadening the scope. The model explains the result. The backend calculates dates, scope and permissions.

## Outcome advice

Enable Activity planning and outcome learning. Check `contextualAdvice` on `GET /me/activity/continuity`. The existing Activity history supplies up to 100 eligible outcomes. A repeated attempt on the same assignment does not create another sample. The comparison considers matching steps, repository, routine version, visible sources and current feedback. It can abstain. A repeated failure identifies the affected step, without establishing its cause.

```ts
const activity = await client.activity.continuity({});
if (activity.contextualAdvice && activity.plan) {
  const result = await client.activity.getDelegationAdvice({
    revision: activity.revision,
    steps: activity.plan.steps,
    planId: activity.plan.id,
  });
  if (result.advice) console.log(result.advice.detail, result.advice.examples);
}
```

When reviewing a saved draft, send its current editable steps with its `planId` and the Activity revision. The server resolves any routine and version from that draft. Sending steps alone compares manual plans. A routine ID alone reviews prior outcomes without binding new repository targets. If the draft was replaced or discarded, refresh Activity before retrying.

Open supporting assignments to inspect the actual evidence. Dismissing a recommendation records its bounded evidence identifier. New evidence may change that identifier. A proposed build check must use the currently selected commit. Repeated checks of one commit cannot establish this pattern. It takes verification on at least two distinct commits. A 40-character branch name, package value or check name stays part of the comparison. Adding it only edits a draft. Normal validation and approval still apply. No historical token, permission or approval is reused. Forgotten, inaccessible, uncertain or contradictory examples can remove a recommendation.

## Interrupted speech

A goal review can include up to four current tracking results per goal. Ask about a specific goal to see its individual steps. For a managed voice follow-up, a single successful, visible review can also supply a short list of confirmed GitHub publications alongside the spoken summary. GAIA drops these extra facts if the result is redacted, collapsed or exceeds its speech context budget. A published tag alone provides no evidence that a CI job passed.

Managed calls that support contextual handoff can retain one short-lived reference to an interrupted explanation for up to 90 seconds. The call can handle a brief clarification followed by “Continue explaining.” Stopping or changing topics clears the reference. Ending or reauthorizing the call discards it. No interruption record becomes a durable memory. A request to continue an explanation grants no permission to replay work.

On a playback-gated Realtime connection, acknowledge actual completion, including a completed tool-only turn with an empty audio queue. Clear, timeout and interruption are distinct from completion. Send cancellation only when the server advertises support. A new turn invalidates an older pending continuation. Other transports rely on their existing provider controls and authorized history. Generated audio is not proof someone heard it.

## Validate and roll back

Use a disposable local owner. Start with `test/acceptance/insights/ContextualPlanning.acceptance.mts` in backend-core, then `SituationsConversation.acceptance.mts --budget` for text, `--voice` or `--realtime`, and `ExplanationRecovery.acceptance.mts` for a spoken follow-up. These scripts require `GAIA_INSIGHTS_FIXTURE_FILE` and `--disposable-owner`. The recovery case asks for goals in everyday language. Add `--name-tool` to exercise the spoken tool name as well. Use `--release-checks` only with a private rehearsal fixture whose Android goal has a verified release and no CI evidence. Review the transcript to confirm it distinguishes publication from CI. Verify the lookup happened before interrupting. Score the clarification and resumed explanation as separate utterances, and check that the request to continue does not add a task. The voice cases need synthetic speech fixtures and configured provider credentials. They may consume provider quota. Check that the saved goal revision remains unchanged.

Disable account planning to hide estimates, turn off Activity learning to stop advice, or disable spoken offers independently. During rollout, migrate the conversation table before starting the updated backend. Apply the same migration in SQLite and PostgreSQL. Keep the additive column until all updated processes are drained before considering a downgrade.
