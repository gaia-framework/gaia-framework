---
"@gaia-framework/backend-core": minor
---

New task Runs use automatic context management by default and load authorized conversation history without a five-message cutoff. The stock YAML sets `mode: auto`. Explicit and inherited automatic settings both use local token estimates when provider context information is missing. Set `ai.llm.options.execution.context.mode` to `disabled` to keep token-based trimming without automatic compaction. Native provider extensions that call `prepareRequest` should supply a context adapter and a known input window. Longer inputs and provider compaction can increase usage.
