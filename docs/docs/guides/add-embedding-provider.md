---
sidebar_position: 1
---

# How to Add a New Embedding Provider

Embedding providers implement GAIA's typed `EmbeddingModelProvider` boundary. The application
resolves the immutable space before invoking the adapter:

```text
EmbeddingRequest(text, resolvedSpace, purpose, abortSignal)
  -> provider request
  -> EmbeddingResult[] in that exact space
```

Do not select defaults, dimensions, task types, transformations, or fallback models inside a
provider adapter. Add model metadata with `defaultDimension`, `supportedDimensions`, `modalities`,
and supported document/query purposes. The deprecated `dimension` and `name` aliases exist only for
SDK compatibility.

Provider implementations must:

- accept only exact cataloged models and supported dimensions;
- propagate cancellation and the shared request timeout;
- return one finite, nonzero vector per bounded application chunk;
- map authentication, rejection, rate limiting, outage, transport, timeout, cancellation, and
  malformed responses to typed sanitized embedding failures;
- keep API keys, source text, vectors, and provider payloads out of logs and errors;
- declare modality capabilities without exposing public non-text ingestion.

Add fixture coverage for every model, dimension, and query/document purpose. Also prove that two
same-dimension models produce different space keys and cannot share a generation. See
[Embeddings](../core-concepts/embeddings.md) for profiles, activation, APIs, and index operations.
