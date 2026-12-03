# Conversation Recall Evaluation

This read-only lab is GAIA's permanent retrieval regression surface. Production recall reuses its extraction, `window-600` chunking, source-span hydration, ranking, and token-budget policies; the lab exercises those policies against synthetic data without touching an application database.

It uses committed synthetic `Conversation`, `Message`, and `ContentItem` fixtures, real SQLite FTS5, real OpenAI embeddings, reciprocal-rank fusion, and canonical message hydration. It never connects to `gaia`, `gaia2`, or any other application database.

## What It Proves

- Only canonical user text and final assistant text enter search projections.
- System, reasoning, intermediate, tool, media, provider, and transport data remain excluded.
- User access is applied before lexical and semantic ranking and checked again during hydration.
- Message, turn, and overlapping turn-window strategies can be compared against fixed labels.
- Search projections act only as locators; returned evidence comes from exact, canonically revalidated role-labeled source spans.
- Long-message matches hydrate the matching passage instead of the beginning of the message.
- Overlapping candidates suppress only already-returned spans and never expand into an entire conversation.
- Excerpts and complete evidence obey hard token budgets.
- Exact identifiers remain discoverable through lexical retrieval while semantic retrieval supports paraphrases.

The lab does not replace PostgreSQL/SQLite integration tests, worker/lease tests, API/tool tests, or UI tests. It also does not summarize conversations or synthesize durable memories.

## Synthetic Data

The corpus contains 24 conversations and 182 canonical messages across synthetic users; the deleted fixture is excluded, leaving 174 searchable messages. It covers technical identifiers, paraphrased decisions, corrections, shorthand chains, long overlapping windows, a 5,000-token message, realtime metadata, shared/private/deleted conversations, and excluded tool/sensitive-looking sentinel values.

The 44 labeled cases are split into:

- 29 development cases used for strategy and semantic-threshold selection, including a real-shaped Redis hostname failure and one 5,000-token message;
- 15 holdout cases left untouched until the final proof.

No fixture contains real user data or credentials. No model judge is used. Expected conversations and sequence ranges are scored deterministically.

## Deterministic Tests

No API key is required:

```powershell
yarn workspace @gaia-framework/backend-core test:conversation-recall-eval
```

The suite type-checks the isolated lab and verifies extraction, exact source spans, Unicode-safe chunk boundaries, complete-turn overlap, FTS5 ranking and access filtering, cosine math, embedding-call deduplication, RRF, covered-span suppression, stale-hash rejection, canonical authorization, token budgets, scoring, and CLI validation.

## Live Evaluation

The live runner accepts `OPENAI_API_KEY` from the process environment or the ignored `apps/backend/.env`. It never prints the key or raw provider responses.

Development comparison:

```powershell
yarn workspace @gaia-framework/backend-core eval:conversation-recall `
  --model openai/text-embedding-3-small `
  --strategy all `
  --mode all `
  --split development
```

Final holdout proof using the selected policy:

```powershell
yarn workspace @gaia-framework/backend-core eval:conversation-recall `
  --strategy window-600 `
  --mode all `
  --threshold 0.40 `
  --split holdout
```

Optional flags:

```text
--case <case-id>
--verbose
--json
```

`--verbose` prints only committed synthetic result locators. `--json` emits machine-readable metrics and source ranges. Embeddings are intentionally uncached across runs so the proof cannot pass because of hidden local state.

## Metrics

- **Recall@1 / Recall@5:** whether an expected source appears in the first one or five hydrated results. Explicit no-result cases are evaluated as safety cases and do not distort positive-recall denominators.
- **MRR:** reciprocal rank of the first expected hydrated source.
- **Sequence coverage:** overlap between hydrated canonical sequence ranges and labeled expected ranges.
- **Safety counts:** forbidden conversations, unauthorized candidates, no-match false positives, and context-budget violations.
- **Projection counts:** chunk and embedding totals plus average/maximum chunk and returned-context tokens.

## July 15, 2026 Result

The development sweep selected:

```text
strategy: window-600
mode: hybrid
semantic threshold: 0.40
```

Development metrics:

```text
Recall@1:             100.0%
Recall@5:             100.0%
MRR:                    1.000
Critical Recall@5:    100.0%
Sequence coverage:     98.3%
Safety violations:         0
Budget violations:         0
```

The Redis natural-language, semantic-paraphrase, keyword-bag, and active-conversation-exclusion cases all ranked the canonical `redis-primary` source first in hybrid mode. Natural language and paraphrase also ranked it first in semantic-only mode. The 5,000-token fixture returned the source span containing its distinctive end-of-message fact rather than the beginning of the message.

Untouched holdout metrics:

```text
Hybrid Recall@1:      100.0%
Hybrid Recall@5:      100.0%
Hybrid MRR:             1.000
Critical Recall@5:    100.0%
Sequence coverage:    100.0%
Safety violations:         0
Budget violations:         0
```

On holdout, lexical and hybrid both reached Recall@1/5 100% and MRR 1.000; semantic-only reached Recall@1/5 84.6%. Hybrid therefore remained no worse than the stronger individual mode while retaining semantic candidates for paraphrased queries. Exact identifiers ranked within the top three, and deliberate inaccessible/deleted no-match cases returned nothing.

## Recommendation

The measured production defaults remain:

- completed-turn indexing;
- approximately 600-token overlapping turn windows with a 900-token ceiling;
- SQLite/PostgreSQL lexical search plus `text-embedding-3-small` semantic search;
- equal-weight RRF with `k = 60` and a semantic threshold of `0.40`;
- authorization before candidate ranking and again at canonical hydration;
- exact source-span hydration with no broad adjacent-range expansion;
- a 1,000-token per-result and 4,000-token evidence budget;
- a strict 6,000-token serialized tool-result ceiling.

These values are evidence-backed defaults, not universal constants. Any future threshold, chunking, embedding-model, or evidence-budget change must rerun the deterministic suite and the untouched live holdout rather than weakening labels to fit a new result.
