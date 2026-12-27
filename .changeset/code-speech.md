---
"@gaia-framework/backend-core": minor
---

Add opt-in read aloud, voice calls, task-scoped transcript and recording playback, and voice delegation to the existing GAIA Code runner. Voice requests use paired access, repository grants and the same tool approval checks as typed tasks.

Fix an issue where the regular Assistant could accept a typed question during a GPT Live 1.2 WebSocket call without speaking the reviewed answer.

Recover incomplete spoken answers to grouped questions with an explicit read-back, and prevent Google Duplex calls from falling behind when the client schedules audio playback. Update voice media workers before the API gateway to accept the optional playback setting.
