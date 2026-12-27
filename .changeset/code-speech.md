---
"@gaia-framework/backend-core": minor
---

Add opt-in read aloud, voice calls, task-scoped transcript and recording playback, and voice delegation to the existing GAIA Code runner. Voice requests use paired access, repository grants and the same tool approval checks as typed tasks.

Fix an issue where the regular Assistant could accept a typed question during a GPT Live 1.2 WebSocket call without speaking the reviewed answer.

Recover incomplete spoken answers to grouped questions with an explicit read-back, and prevent Google Duplex calls from falling behind when the client schedules audio playback. Update voice media workers before the API gateway to accept the optional playback setting.

Restore missing spaces between Google and Vertex voice caption fragments when the complete read-back matches the Code task update. This lets clients show the saved audio alongside its matching update.

Keep a separated comma or colon after “Code answer” out of a spoken draft while preserving punctuation within the answer.

Require read-back on GPT Live 1.1 for OpenAI Code calls. Discard contradictory unconfirmed choices and allow a separate confirmed reply when a pause splits an answer.

Keep Code calls connected after individual recognition failures, bind delayed answers to the original question and read Azure confirmation prompts separately from chat history. Delegated Vertex calls wait longer for short spoken answers after pauses.
