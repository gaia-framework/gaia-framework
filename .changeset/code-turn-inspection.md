---
"@gaia-framework/backend-core": minor
"@gaia-framework/action-executor-core": minor
"@gaia-framework/local-agent": patch
---

Include public progress, provider summaries, elapsed time and verified usage in GAIA Code turn details. Accept decoded clarification choices and preserve completed compactions on their original turns.

Support on-demand edit patches and check output, context budget snapshots and bounded renewal of active Code pairings.

Use the Assistant durable run policy by default, retry transient observation failures and honor model-specific reasoning effort on Code turns and queued follow-ups.

Surface pending workspace and debugger tool approvals to the task owner. Bind each decision to the live run and current policy, and retain delivered final answers when a model omits the report tool.
