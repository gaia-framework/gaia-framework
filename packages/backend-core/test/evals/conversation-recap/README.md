# Conversation Recap Evaluation Gate

This deterministic contract protects the production `summarize_conversations` schema and validation policy. It validates strict output shape, evidence IDs, authorization, sensitive-text exclusion, correction/conflict citations, and output budgets without using another model as a judge.

```powershell
yarn workspace @gaia-framework/backend-core test:conversation-recap-eval
```

The paid live gate exercises the production OpenAI adapter over synthetic recent/explicit conversation sets:

```powershell
yarn workspace @gaia-framework/backend-core eval:conversation-recap --runs 3
```

The initial GPT-5.6 Terra gate passed 24 of 24 calls across three runs. Re-run it after changing the model, prompt, schema, or validation policy. Package consumers still opt in with `conversationRecall.recap.enabled`; search, recent metadata, and exact history retrieval do not depend on recap.
