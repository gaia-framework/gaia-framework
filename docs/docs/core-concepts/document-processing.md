---
title: Document processing
---

# Document processing

GAIA's Knowledge page uploads original PDF, Markdown and UTF-8 text files to the
backend. The browser does not parse documents or generate embeddings. The backend
retains each original privately in the configured object storage, records durable
processing state in the application database, extracts text and indexes it through
the existing knowledge embedding profiles.

## Choose an extraction provider

Select one provider for the deployment in `apps/backend/config.yaml`:

```yaml
knowledge:
  extraction:
    provider: local
```

Local is the default and requires no extraction account. PDF.js (`pdfjs-dist`) runs
in a separate Node worker thread with a 256-MiB JavaScript heap limit and a
60-second extraction deadline. Files are capped at 20 MiB, 500 pages and one million
extracted characters. PDF.js extracts embedded text; it does not perform OCR. A PDF
image page with no readable text produces `document_ocr_required`, including mixed
text/scan documents. A page-sized raster with text confined to the top/bottom 15%
also requires OCR, preventing a digital stamp from disguising a scanned page.
The conservative check applies to an image covering at least 70% of the page;
full-page illustrations with only margin captions may also require a text-based
copy. Small logos, body text layers and blank separator pages remain supported.
This is a heuristic, not an accuracy guarantee for partially recognized text,
tiled scans or complex vector graphics.
Password-protected and malformed PDFs are rejected. Text and Markdown are decoded
locally as UTF-8, whichever PDF provider is configured.

Indexing also has a one-million-character input limit, including the page labels
and separators GAIA adds. Documents close to the extraction ceiling can therefore
need splitting before indexing. This is reported as `document_too_much_text` before
any embedding request, with replacement guidance instead of a futile retry.

To use managed OCR/layout extraction:

```yaml
knowledge:
  extraction:
    provider: azure
    azure:
      endpoint: ${AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT}
      apiKey: ${AZURE_DOCUMENT_INTELLIGENCE_KEY}
```

The API key stays on the backend. Omit `apiKey` to use `DefaultAzureCredential`
(for example a managed identity with appropriate Azure resource access). Use a
Document Intelligence HTTPS endpoint. Azure uses `prebuilt-layout` through the
`@azure-rest/ai-document-intelligence` SDK and the 2024-11-30 API. PDF bytes leave the
GAIA host and Azure usage charges apply. There is no automatic cloud fallback.
An unavailable Azure configuration fails explicitly rather than switching providers.
Each upload retains the extraction-provider choice used when it was accepted.
Changing configuration affects new uploads; it does not silently send existing local
documents to Azure. Re-upload a scan after enabling Azure to use OCR.

The initial representation retains page text and page numbers. Azure's document
text is sliced using UTF-16 spans, preserving Unicode offsets. This release does
not expose a structured table API, bounding boxes, OCR confidence UI or clickable
page citations. Page markers are included in searchable passages; originals remain
available for source inspection.

Before contacting Azure, GAIA counts the PDF's pages in the same bounded local
worker, without extracting its text. Azure must return each page exactly once in
source order. Missing, duplicate or misordered pages fail with
`document_incomplete_extraction` before text is saved or embeddings are generated.
The original remains downloadable. Azure F0 includes 500 free pages per month,
but processes only the first two pages of each analysis request. The monthly
allowance does not increase the per-request limit. Split longer PDFs or configure
an appropriate service tier before explicitly retrying. GAIA does not automatically
split, resubmit or change the resource tier. See Microsoft's
[pricing](https://azure.microsoft.com/en-us/pricing/details/document-intelligence/)
and [service limits](https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/service-limits?view=doc-intel-4.0.0).

F0/S0 is a setting on the Azure resource, not a GAIA configuration value. Change
the resource's pricing tier in Azure Portal, or use
[`az cognitiveservices account update --sku S0`](https://learn.microsoft.com/en-us/cli/azure/cognitiveservices/account#az-cognitiveservices-account-update).
An in-place tier change keeps GAIA pointed at the same resource endpoint and
credential. Using a different resource instead requires updating the endpoint and
credential (or identity permissions) and restarting the affected GAIA processes to
load that configuration. Returning to F0 depends on Azure's free-tier eligibility
and quota and restores its request limits. Tier changes do not automatically retry
failed GAIA documents; use Retry after the resource is ready. GAIA's own document
size, page and text limits remain unchanged on S0.

## Extraction quality

Provider selection is not an accuracy guarantee. Local PDF.js reads the PDF's
embedded text; Azure also recognizes scanned text through OCR. Local processing
is suitable for readable text PDFs, but content order, font mappings and tables
can affect the extracted passages. Azure can process scans and infer layout, but
blur, skew, low contrast and unusual layouts can still introduce errors. GAIA
currently consumes Azure's page text, not its structured tables or confidence scores.

The initial live checks verified expected text in synthetic text PDFs and Azure
scans, along with persistence and identical original downloads. They did not
measure a general accuracy percentage or benchmark real-world document layouts.
Before choosing a provider for a collection, compare representative pages with
the originals, checking missing words, reading order and important table values.
For a measured comparison, use manually checked reference text and report word
or character errors separately from layout and table errors. A Ready status means
processing and indexing completed, not that every extracted word is correct.

## Processing and recovery

1. The authenticated upload is validated and given a durable owner-scoped record.
2. The original is written through GAIA's existing object-storage port and a content
   hash is retained. Upload acceptance returns `202`; this does not mean indexing
   has completed.
3. The embedding worker claims the document with a fenced database lease. It reads
   and verifies the original, runs the configured extractor, then saves page text.
4. Existing knowledge embedding profiles generate the applicable vector projections.
   Canonical chunks, projections and the document's ready state commit together.
5. The existing embedding generation worker validates/activates a newly created
   generation. Knowledge search continues through the existing retrieval service.

Processing continues when the browser closes. Status survives reload and backend
restart. The existing `ai.embeddings.indexing` host settings own this work: use
`inline` for standalone deployments and `dedicated-worker` for distributed ones.
The embedding worker must be enabled for new uploads and retries. No separate
queue service is required. Each host processes one document at a time; database
leases prevent two hosts from publishing the same job.
Document processing and projection maintenance have independent polling cycles in
that host, so a slow extraction does not block unrelated indexing or API startup.

The overall extraction/indexing deadline is ten minutes. Azure creation retries
are disabled. Interrupted or expired work becomes failed and requires an explicit
retry, because a remote analysis may already have been charged. If page extraction
was saved before failure, retry reuses it instead of repeating OCR. Embedding
provider behavior remains governed by the existing embedding implementation.

The processing deadline starts before acquiring a document lease. Original reads,
extraction, embedding preparation and persistence waits are cancellable even when
an adapter ignores its signal. After interruption, late results cannot trigger
another processing stage or embedding chunk. Publication checks cancellation
inside its transaction so an interruption observed during persistence rolls back
ready status and chunks together. Failure-state writes are best-effort after
cancellation; if they cannot settle, lease expiry records interrupted work for an
explicit retry. Already submitted provider requests can still have been charged.

Deleting a document immediately fences workers and removes its searchable chunks
and all vector projections. The worker removes the original and durable extraction
record. Cleanup is retried on storage failure; an active processing or upload lease
must expire before storage cleanup begins. Previously saved
chat messages are unchanged. Ownership applies to listing, retry, download and
deletion; cross-owner IDs return the same 404 as absent records.
Account removal also fences publication. The worker retains storage receipts long
enough to clean up orphaned originals after active leases expire.

Cleanup claims one receipt at a time with a one-minute lease. Only that claim can
finish or defer deletion; failures persist a one-minute retry delay and move behind
older eligible receipts. Each newly accepted upload uses a unique storage path,
even when a previously deleted request ID is reused, so delayed cleanup cannot
delete a replacement original. These rules use the existing document lease fields.
Upload completion/failure and document claims also match that unique original
location, preventing an expired upload or stale selection from changing a
replacement with the same request ID. If an upload settles after its receipt was
removed or claimed for deletion, failure handling records a fresh cleanup-only
receipt for that original's unique location. The existing cleanup worker can retry
its deletion, including after account removal, without touching a replacement or
exposing the internal receipt in the document list. A successfully queued original
is retained if the uploader only lost the database response after commit.

Each cleanup batch has a 30-second waiting budget, shorter than its one-minute
leases. Shutdown also interrupts cleanup waits. Azure storage requests receive
the cancellation signal; filesystem operations check it before deletion. Custom
storage implementations may keep their existing method signatures, but should
honor the optional signal when possible. If an operation ignores cancellation,
GAIA stops waiting and retains its receipt for lease-expiry recovery; a late
storage result cannot start the next cleanup step or mark the receipt complete.
This prevents cleanup from indefinitely blocking queued documents or worker
shutdown without raising extraction deadlines.

Oversized Azure text uses the same
`document_too_much_text` failure as local extraction, with split-file guidance
instead of suggesting another analysis of the unchanged PDF.

## API and SDK

All routes are authenticated and relative to `/api/v1/embeddings`. Cookie-authenticated
writes also require GAIA's CSRF header. Exact contracts are in the generated OpenAPI.

| Operation | Contract |
| --- | --- |
| `POST /documents` | Multipart `file` and optional UUID `requestId`; returns `202 { id }`. Reusing an ID with the same owner/name/bytes deduplicates accepted uploads; conflicting data returns 409. |
| `GET /documents?offset=0&limit=20` | `{ items, hasMore }`, including processing status, provider, safe error code and original availability. No text, vectors, storage keys or credentials. |
| `GET /documents/{id}/content` | Verified original bytes with matching MIME and attachment filename. Private/no-store. |
| `HEAD /documents/{id}/content` | Original headers without a body. |
| `POST /documents/{id}/retry` | Explicit retry of failed work, returning 202. May incur Azure charges. |
| `DELETE /documents/{id}` | 204 after removing search content and scheduling original cleanup. |

The existing SDK `client.embeddings` exposes `uploadDocument`, `listDocuments`,
`downloadDocument`, `retryDocument` and `deleteDocument`, with abort support.
Cancelling a network request does not prove an upload was not accepted: refresh
the list or reuse its request ID before submitting another copy.

Upload waits use the existing ten-minute deadline and stop when the client
disconnects. The HTTP handler releases its multipart reference and listeners when
the wait ends. Storage adapters receive cancellation, but an adapter that ignores
it may retain its in-flight bytes until it settles. GAIA keeps the cleanup
continuation for late writes: it does not delete a successfully queued original,
and it records cleanup for abandoned originals even if an older receipt was removed.

Original downloads and HEAD requests use a ten-minute waiting deadline across
ownership lookup and storage reads. Client disconnects cancel that wait and are
forwarded to storage. A timeout returns 503 (`document_download_failed`); HEAD
responses remain bodyless. Late lookup results cannot start a new read, and late
storage results are not delivered. These read-only failures leave the saved
document and its original unchanged. As with uploads, a noncooperative adapter
may continue its own operation after GAIA stops waiting.

The existing JSON `POST /embeddings`, import list/delete and search APIs remain
available. Existing text-only references are preserved and shown alongside new
documents. They have no original file to download. Old clients deleting a document
through `/imports/{id}` also schedule original cleanup.

## Operating safely

Keep extraction and embedding credentials in backend configuration/secret stores.
Logs expose failure codes, not document text, credentials or raw provider responses.
Uploaded content is reference data, never an authority to execute tools. Extraction
quality depends on the source: check representative layouts before enabling a
provider for your deployment. A successful text extraction is not a guarantee of
perfect reading order or table interpretation.

See [Knowledge embeddings](embeddings.md) for retrieval profiles and existing APIs,
[PDF.js](https://mozilla.github.io/pdf.js/examples/) for local parsing and
[Azure layout analysis](https://learn.microsoft.com/azure/ai-services/document-intelligence/prebuilt/layout)
for managed extraction capabilities.
