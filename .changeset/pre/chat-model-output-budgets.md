---
"@gaia-framework/backend-core": patch
---

Use model output limits for chat by default, align automatic compaction and request accounting, and identify replies truncated by an output limit. Configure the fallback for unknown model limits with `ai.llm.options.fallbackOutputTokens`. Remove GPT-4o audio preview and transcription entries from the OpenAI chat catalog while retaining Speech support.
