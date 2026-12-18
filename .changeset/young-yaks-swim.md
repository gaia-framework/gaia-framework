---
"@gaia-framework/backend-core": minor
"@gaia-framework/core-sdk": minor
"@gaia-framework/browser-sdk": minor
---

Add opt-in Gemini Live 1 and Gemini Live Duplex 1 voice calls with GAIA task delegation and optional camera sharing. Clients can discover the available delegation modes and send rate-limited JPEG frames on supported Live calls.

Speed up eligible delegated tool requests with Gemini reasoning. GAIA sends approval questions and verified task outcomes to the active Gemini Live call for spoken delivery.

Improve recognition of spoken lookups when a transcript drops a word. When an incoming voice request is unclear, GAIA can ask for clarification without starting a task or granting permission.

Allow per-model time budgets for the first tool decision and optional shadow measurements of early tool planning. Shadow planning is disabled by default.

Save Azure GPT-Live assistant audio independently of full-call recording. Azure supports session replay while OpenAI retains individual reply clips.
