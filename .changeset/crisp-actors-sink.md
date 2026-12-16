---
"@gaia-framework/backend-core": minor
---

New task Runs use automatic context management by default and load authorized conversation history without a five-message cutoff. Omit the entire context block to inherit estimated input budgeting for providers without a usable window or counter. Explicit `auto` remains strict. Set `ai.llm.options.execution.context.mode` to `disabled` to keep token-based trimming without automatic compaction. Native provider extensions that call `prepareRequest` should supply a context adapter and a known input window. Longer inputs and provider compaction can increase usage.
