---
title: Managed web retrieval
---

Managed web retrieval lets a Run search, open public pages, find captured passages,
and follow links recorded in an extracted page. Tavily supplies search and extraction;
Firecrawl can supply an optional extraction fallback. GAIA does not operate a search index.

The primary provider is selected explicitly with `tools.web.provider: tavily` (the default
and currently supported primary). Provider credentials remain in integration configuration
and are never included in a Run policy snapshot. Unknown cost estimates remain unknown;
a USD spending cap requires explicit account-specific estimates before a paid admission.

## Ownership and maintenance

Web retrieval belongs to the **Core AI bounded context**, alongside chat and tools.
It supplies evidence to existing Runs; it does not own an independent business workflow.
Keep this dependency direction when extending it:

| Responsibility | Owner |
| --- | --- |
| Capture identity, URL safety, search constraints, citation and evidence rules | Core domain models and pure `domain/services/web` policies |
| Admission, retrieval, fallback and authorized source assembly | Core application `WebRetrievalService`, through repository/provider ports |
| Tavily/Firecrawl HTTP, tool schemas, SQL persistence and retention | Core infrastructure adapters |
| Registration in API, worker and external-consumer composition | Existing DI/composition roots |
| Saved message/source transport | Message DTOs, SDK contracts and client mappings |
| Page grouping, titles and Opened labels | Client presentation; immutable evidence stays unchanged |

The pure policies in `packages/backend-core/src/core/domain/services/web` group
rules by responsibility, with tests beside the policy they exercise:

| Folder | Rules |
| --- | --- |
| `retrieval/` | Capture identity and URL safety, focused reads, search discovery and request constraints |
| `evidence/` | Shown-answer context and evidence selection, Markdown citations/quotations, publication witnesses and request evidence obligations |
| `review/` | Final-candidate context, synthesis/audit validation, assessment spans, revision feedback and private output schemas |

`WebRetrievalInstructions.ts` holds capability-wide guidance. The private final-candidate
prompts live beside their review policy in `review/candidate/WebFinalCandidateReviewInstructions.ts`;
the policy retains its existing prompt exports. These folders organize the existing Core
capability without creating a new module or changing its runtime boundaries.
Keep closely related private helpers in the same file.
Add a new policy only when it has a distinct rule and useful independent tests; avoid
one-file-per-helper, a generic workflow engine, or a parallel Run lifecycle.
Use named options for optional review feedback so callers cannot confuse positional
values. Provider ports are the extension point for a new search/extraction service;
the existing model loop remains the owner of investigation and continuation.

A future business-specific web monitoring or ingestion workflow may belong in a
module. Its public application service can use an explicit shared port wired by DI.
Do not move retrieval into `modules/web` solely to reduce Core's file count, and do
not make Core import module internals. `shared/` remains for genuinely cross-context
contracts and primitives, not web-specific evidence rules.

## Enable the capability

The capability is disabled by default, including when `tools.defaults.enabled` is
true. Add credentials to the backend environment, using the existing mappings:

```dotenv
TAVILY_AI_API_KEY=your-tavily-key
# Required only if you enable the optional fallback:
FIRECRAWL_API_KEY=your-firecrawl-key
```

Configure the backend in `config.yaml` or `config.local.yaml`:

```yaml
tools:
  capabilities:
    web:
      enabled: true
  web:
    provider: tavily
    firecrawlFallbackEnabled: false
    retentionDays: 30
```

The provided application configuration also maps `WEB_TOOL_ENABLED`,
`WEB_FIRECRAWL_FALLBACK_ENABLED`, and `WEB_EVIDENCE_RETENTION_DAYS`. External backend
consumers use the same typed configuration and public builder composition. Configure
both API and Run workers consistently. Enabling the capability requires Tavily
credentials; Firecrawl credentials are required only when its fallback is enabled.

The `web` tool collection contains `web_search`, `web_open`, `web_find`, and
`web_follow_link`. Existing tool selection and approval rules still apply. These
tools require an authorized durable Run. Use voice task delegation for web research.
Existing Tavily, browser, and scraping tools remain separate capabilities.

The existing `firecrawl` collection still exposes `scrape_url` for a page and
`crawl_url` for a site crawl when that capability is enabled. Use those for an
explicit scraping/crawling task; they do not automatically create the managed
web capture and saved-source records described below. The new `web` collection
is the normal research path. `tools.web.provider: firecrawl` is not currently
supported: Firecrawl is an optional extraction fallback, not the primary search
provider in this implementation.

The standalone Firecrawl tools use the current v2 scrape/crawl endpoints and the
same `FIRECRAWL_API_KEY` mapping. `scrape_url` returns JSON-encoded Markdown;
`crawl_url` returns a JSON-encoded array of documents with Markdown and metadata.
For example, call `crawl_url` with `{ "url": "https://example.com/", "limit": 1 }`
to request one page. The optional limit accepts 1–1000 pages; omission preserves
the existing 1000-page limit, so set it deliberately for small tasks. A completed
crawl does not guarantee every discovered page was retrieved successfully.

Polling is sequential, accepts pagination only for the recorded Firecrawl job,
and honors Run cancellation. Once a crawl job ID is known, cancellation or a
local failure attempts to cancel that job with the provider. A lost start response
can leave its outcome unknown; the tool does not silently submit another crawl.

## Optional audit verifier

By default, the selected conversation model also performs the private synthesis
and evidence audit. You can explicitly select another registered model for the
existing audit stage:

```yaml
tools:
  web:
    auditVerifier:
      model: openai/gpt-6.1-sol
      maxTokens: 8192
      reasoningEffort: high
```

Configure that model's provider and credentials through the existing backend
integration settings. The verifier receives bounded user requests, the proposed
answer and recorded evidence excerpts. Search, tools and synthesis continue with
the conversation model; the verifier does not execute tools or add another review
stage. A rejected answer returns to the existing authorized tool loop.

The optional verifier policy is saved in the current Run snapshot and survives
recovery. Changes apply to newly admitted Runs. Client messages, retrieved pages
and historical Run policies cannot select the verifier. Its settings are separate
from the conversation model: omitted values use the verifier model's defaults,
without inheriting the caller's sampling, reasoning or output settings.

The provider must support tool-free completion. GAIA uses its native structured
output when supported and otherwise applies the existing strict text protocol.
An unavailable or unsupported configured verifier fails the Run; it does not
silently select another model. Cancellation, SQL authority checks, exact recorded
source identities and final witness validation still apply.

A stronger verifier is still a fallible model, not proof that a claim is true.
Qualify the configured model combination against your workloads. Review calls
incur their own provider usage; the main Run request counter is not a complete
token or billing ledger for private reviews.
An audit can correctly reject unsupported drafts while the conversation model
fails to produce a suitable revision. This configuration does not make the
retrieval or synthesis model more capable, and does not guarantee completion.

## Limits and fallback

Existing Run timeouts and model/tool iteration settings govern the investigation.
There are no research modes or additional research stopwatch. Provider request
timeouts, bounded responses, bounded capture text, and page windows protect resources.
Truncated evidence is disclosed in the tool result.

For dated searches, `endDate` must be later than `startDate`; use the following
date as the end of a one-day interval. Set `filterByPublishedDate: true` to ask
Tavily to exclude results outside that interval. Set `language: "es"` and
`filterByLanguage: true` for Spanish sources, for example. A strict language
filter requires a language; a strict date filter requires both dates. These
optional fields leave existing requests unchanged when omitted.

Search filtering is not publication-date verification: open the result and check
its actual date and language. Optional `providerReportedDate` in tool evidence is
the provider's estimate of publication or last update, not proof of the original
publication date. It is distinct from GAIA's `observedAt`. Models must cite the
recorded URL rather than translating a path to an unobserved locale.

Optional `tools.web.maxProviderCalls` and `tools.web.maxEstimatedCostUsd` constrain
paid attempts per Run, including fallback attempts and uncertain requests. A USD
cap requires account-specific `estimatedCosts` for each enabled operation:
`tavilySearch`, `tavilyAdvancedSearch`, `tavilyExtract`, and `firecrawlExtract`.
Use conservative current estimates. These are reservation estimates, not confirmed
provider charges. Changing deployment settings does not rewrite an admitted Run's
snapshotted policy; the live enable switch can stop further web operations.

Firecrawl fallback is attempted only after a definite eligible Tavily extraction
failure. A timeout, cancellation, authentication failure, unsafe URL, or uncertain
dispatch does not authorize a second billable request. Recovery reuses accepted
results and does not silently repeat a dispatched request with an unknown outcome.

## Captures and saved sources

`web_search` returns snippets with source references. `web_open` extracts a URL or
search reference; subsequent windows and `web_find` operate on that immutable
capture without another provider request. `web_follow_link` takes a recorded link
handle. Explicit refresh creates a new capture.

The model-facing `web` tool keeps outgoing link IDs and labels, while the backend
retains their canonical target URLs in the immutable capture and accepted result.
Use `web_follow_link` with the recorded ID; no target URL needs to be constructed.
Shown page prose, the opened page's citation URL and recorded link order remain
unchanged. The application service still exposes full authorized results. Activity
can show a compact recorded-link count; saved sources continue to identify the
sources actually searched, read and cited.

Opening a search reference without `startLine` selects a bounded window near text
matching the original search query. Selection uses visible Markdown text, ignoring
link destinations and hidden HTML, with explanatory prose and its nearest section
heading preferred over repeated identifiers in examples. Page windows use uniform
query-term coverage so a rare word does not outweigh the requested definition.
When the selected explanation already fits the initial physical window and its
character limit, keep the document head too. This can retain title/byline/date
context without spending another request; it does not invent missing metadata.
Code remains selectable when it contains the requested term. Selection adds no
provider or model request. The query is private capture lineage, not source
metadata or evidence. Explicit `startLine`
always wins. Direct URLs, older captures without query lineage and captures without
matching text retain the first-window behavior. A cached opening, refresh or
recorded-link follow preserves the authorized query lineage.

Opened-page links are ordered by overlap between their visible labels and that
query. This promotes relevant existing handles without guessing destinations or
claiming to have read them. Recorded IDs, immutable capture order and accepted
replay output remain unchanged; ties retain their original order.
An optional `suggestedRelatedAction` supplies a ready-to-call follow action for
one matching recorded link outside the current document. Use it only when relevant
to the unfinished task and permitted by user scope. It does not fetch automatically
or replace reading the target's returned passages.

Search output uses `resultType: "search_discovery"`. Each result has a bounded
`snippet`, `pageOpened: false`, and a `suggestedNextAction` containing the exact
`web_open` source reference. Search results do not carry extracted-page line
windows or outgoing link handles. Opening returns the immutable page window with
an `opened_page` marker and exact `citation.sourceRef`/`citation.url` after the
body and outgoing links. The model must cite this opened URL rather than a different
search result or an outgoing alias. Replayed accepted search and opening operations
receive the current presentation without modifying their saved result or making
another provider request.

When a user requests opening, reading or page-level verification, the model is
instructed to perform the suggested opening before answering. Explicit snippet-only
summaries remain supported. This distinction improves the tool contract; actual
operation completion and answer support still require qualification with the
selected model.

Captures are private to the authorized conversation. Saved messages pin their
evidence; deleting a message releases its references. An originating or recorded
reader Run also retains its captures while queued or running, including approval
and checkpoint pauses that outlast the configured retention period. Maintenance
can remove expired captures after these dependencies end. Accepted tool replay
requires its source handles to remain available; missing evidence fails closed
without dispatching another provider request. A source's observation time describes
when GAIA saw it and does not guarantee it remains available today.

Answers use ordinary Markdown links. Optional versioned `webSources` metadata lists
actual recorded observations and marks URLs linked in the answer. Search result and
Opened labels distinguish snippets from extracted pages. Recording a source does
not establish that every associated claim is correct.

An opened-page result identifies its evidence as `shown_window_only`. Only that
returned text has been read, even if the private capture contains more lines.
`moreLinesAvailable` reports later lines only. `hasEarlierLines` identifies unread
earlier lines and `suggestedPreviousAction` supplies a cached opening for the
previous window. Local find or cached open can reveal needed passages without
another extraction. Selecting a matching window does not establish that it is
sufficient; the model must read further when evidence is missing. Missing page
metadata, such as a title, remains unverified. These instructions help the model
use evidence correctly but do not guarantee compliance or semantic accuracy.

For page-level tasks, a related page or navigation label does not complete the
requested explanation. The tool contract directs the model to follow a directly
relevant recorded link and read that target, or use cached find/paging when the
needed passage is on the current page. Existing Run limits and explicit user
restrictions still apply; snippet-only tasks do not trigger automatic opening.
These are decisions within the existing model/tool loop, not automatic network
requests outside canonical tool invocations.

Find results retain each matching line and add up to two immediately following
lines when available. This exposes definitions that follow a matching heading.
Following context is bounded to 1,000 codepoints per match and all returned match
text/context to 12,000 codepoints, with the existing 20-match ceiling. Only text
actually returned by that operation can support an answer; omitted context still
requires a cached open or another find.

An empty literal find may include `suggestedNextAction` for a shorter word from
the original query that occurs in the same immutable capture. This is optional
navigation assistance: `matches` remains empty, it returns no supporting passage,
and it executes no additional request. The model can use the suggestion within
the existing authorized loop, then read the returned passage before citing it.

Source association recognizes Markdown links, reference links, angle autolinks and
bare HTTP(S) links rendered by GFM. Code examples, images and unused reference
definitions do not count as citations. Only safe, normalized public URLs can match
recorded sources.

Managed-web execution holds final answer text until evidence validation finishes;
ordinary tool and reasoning progress continues. An answer citing managed evidence
receives a bounded, tool-free grounding review even when its URLs are valid.
The review checks claims against recorded passages, preserves identifiers and
numbers, and corrects or removes unsupported details. If the shown passages cannot
answer the question, it explains that limitation in the requested language.
The private review response includes references to the supplied source passages;
GAIA resolves those references to authorized recorded passages, checks their
provenance and validates the final links and quotations before emitting
`message.completed`. Failure returns `web_citation_unverified` instead of saving
that draft as a completed answer. Cancellation remains authoritative throughout.
When the review supplies valid selected source references, GAIA renders any missing
ordinary Markdown links from the recorded URLs, using domain labels.
Already witnessed bare GFM URLs become CommonMark angle links, preserving their
literal URL bytes. A literal citation target or standalone bracket citation that
exactly matches a validated, selected source handle becomes that source's recorded
URL. The same resolution applies before checking each selected block's source, so
another block cannot lend its citation authority. Unknown handles, code, images,
HTML and ambiguous Markdown stay untouched; this does not invent source links.
Unshown managed sources cannot acquire citation authority through that fallback.
The review uses bounded passages actually returned by accepted search/open and
completed cached-open/find operations, plus optional bounded completed-tool context.
Unread portions of private captures cannot substantiate the review. Cached reads
retain their exact returned text privately; activity displays still omit page bodies.
The final-candidate path first synthesizes directly from the original task and
evidence without sending the original unsupported draft back to the model. Once read passages
exist, uncited discoveries supply navigation handles instead of supporting facts.
Separately cited search snippets remain available for mixed answers, and snippet-only
answers retain their snippet evidence.
An evidence-backed synthesized answer then receives one additional audit against
that same bounded evidence projection. The server assigns per-request handles to
actual draft spans and exact shown evidence excerpts. The audit selects those
handles; it cannot write a new explanation, formula, translation, quotation or
stronger paraphrase. Only resolved draft text becomes answer prose, in its original
order. The server rejects invented, repeated or reversed draft handles, rechecks
the selected evidence against the same shown source, binds managed links to that
source and derives ordinary citations. Completed legacy-tool facts can select
separately bounded context excerpts alongside managed blocks. These handles and
evidence selections are private; public message/source contracts are unchanged.
The number of selected spans is bounded by the supplied draft inventory, rather
than a separate sentence cap. The independent twelve-source bound remains.

The audit explicitly assesses every draft span's support and every server-recorded
sentence of the bounded request projection. Claim verdicts distinguish supported
meaning from broader, contradicted or unshown claims. Request verdicts distinguish
answered outcomes, satisfied procedural constraints, explicit limitations and
unresolved work. Earlier context may be superseded; an active request cannot.
Answer/limitation witnesses must refer to draft spans actually retained in the
answer. A valid partial assessment requests correction within the existing native
allowance; it cannot publish. Duplicate, invented or malformed handles fail closed. Private
verdict notes never render. These are server-assigned exact-text handles, not
model-generated objective IDs; a compound sentence still requires semantic review
of all its parts. A limitation needs a concrete stopping reason. Missing metadata
in one article does not establish that
research is exhausted: an authorized continuation can read another recorded result
or refine the canonical search while preserving its filters. No mandatory extra
search overrides a user's scope. These checks enforce provenance and exact spans;
they do not prove semantic entailment, task completeness or preservation of a
qualification when a smaller span is selected. Unsupported claims already present
in the draft still require the model to identify and remove them.

An explicit null witness on a known supported draft span is missing proof. A
revision-only inspection checks all rows, retained ordering and whole-answer
references before requesting correction; it returns no answer text. It does not
invent a source or silently discard that span. Strict rendering still rejects
null witnesses, unknown handles and mismatched sources. Without permitted native
continuation, the incomplete answer remains an error.

For a requested comparison or distinction, displayed prose must address both
sides and their relationship, or state the scoped evidence gap. A publication
date alone does not answer a requested distinction from event timing. Likewise,
a stated purpose does not establish an exhaustive list of possible purposes.
These are synthesis/review instructions, not deterministic semantic guarantees.

If a fully validated selected point mixes citations to different actually shown
sources, the private review may request a source-bound rewrite within the
remaining native allowance. It returns no answer text. Each rewritten point
must still pass the same one-source witness check. Unknown handles, unshown
managed targets, malformed later blocks and exhausted authority remain errors;
this does not authorize merging evidence from different pages into one witness.

The first private synthesis can also request a bounded rewrite when it links an
actually shown managed page but omits that page's selected citation witness.
The complete envelope, every supplied witness and every managed citation must
validate before this diagnostic is available. It returns no text and adds no
source selection. The rejected synthesis never reaches audit; a new native turn
uses the normal synthesis/audit sequence. Strict public parsers still reject the
same incomplete selection, and unshown targets or exhausted authority still fail.

Both private passes receive bounded constraints from completed searches,
including actual date/language filters and cloned domain lists when present.
Domain lists retain explicit empty lists and reject malformed or oversized lists
as a whole. These describe recorded
execution; they do not prove an article's publication date or content language.
No defaults are inferred, and executable refinement arguments remain server-side.
Search-tool results also expose bounded `searchConstraints` derived from the
authorized canonical request, including explicit false flags and domain filters.
Replay regenerates this feedback rather than trusting stored advice. An empty
result or changed query does not waive user-required filters; unrelated searches
with different explicit scopes are not silently forced to inherit prior filters.

To refine a search, call `web_search` with only the new `query` and the returned
`searchInvocationId` as `basedOnInvocationId`. The backend loads the accepted,
completed parent search's immutable canonical request in the same owner and Run,
preserves every effective filter and result limit, and changes only the query.
Do not supply additional filter fields with this form. The child saves its own
effective request, so further refinements do not traverse a chain. Empty results
also return the invocation handle. Saved legacy operations without canonical
request metadata remain readable but cannot authorize this refinement form.
Apply the additive canonical-search-request migration before starting new code.

Original publication claims require a date-bearing publication header, separately
from event facts. A dated URL, title, search filter or provider estimate is not
proof of an article's original publication date.

Each private audit claim declares either `publication: null` or an original
publication witness with an evidence handle and the literal date value. A
declared date must occur in visible extracted article text from the same
immutable capture as the selected claim evidence. Search snippets, destinations
of Markdown links, URL-only labels, code and hidden HTML cannot supply it.
A known witness missing the literal date requests correction within the existing
native allowance; invented handles and cross-capture witnesses fail closed.
The declaration, its notes and witness handles never become public answer prose.
Classification as a publication assertion, the date's meaning and the completeness
of that value remain model judgments; this check is not a universal semantic proof.

The first private synthesis also classifies each exact server request span as an
original-article-publication obligation or another kind of request. Its closed
`requestEvidence` map is stripped before answer parsing. The server binds those
roles to the request's ID, text and active status; a publication obligation stays
pinned through subsequent formulations in that provider execution. The audit
cannot erase it by changing a claim's `publication` to null or calling the
objective a procedural constraint. An addressed publication objective must select
a retained supported claim with a validated publication witness in that exact
request's selected draft spans. Otherwise it needs useful authorized research or
an explicit supported limitation and stopping reason.

This reuses the same synthesis and audit calls and existing native allowance.
Separate executions and concurrent tasks do not share classifications. Snippet-only
provider-date estimates, event dates and unrelated content questions keep their
own roles; no keyword classifier or sticky global news rule infers a requirement.
Initial role classification, publication-role meaning and whether the prose
answers the task remain fallible model judgments, not a proof of truth.

A site-wide masthead or current-calendar date can match today on articles from
different days. It does not establish article publication. Read the article's own
byline/date area or labelled publication metadata. If extraction omits that
information, another permitted result or an explicit unverified-date limitation
is necessary; matching URL dates and provider estimates cannot fill the gap.

Private claim comparisons use `basis: { asserted, shown }` to distinguish the
complete asserted qualification or additional fact from what its passage shows.
Request verdict notes remain strings. The comparison's two strings have a combined
160-character generation target and 1,024-character resource ceiling; request
notes retain those same limits within the existing 48,000-character JSON bound.
Slightly longer diagnostic prose cannot lend source authority and never renders
in the answer. Exact keys, IDs, enum verdicts, source witnesses and quotations
retain their strict validation.

An otherwise valid, fully source-bound accepted audit selection containing an
unobserved attributed quotation can request correction through the existing
native allowance. Every non-quote check must pass first, including all selected
handles, ordering and each block's own source links. The rejected wording never
renders; quotations are not silently edited or normalized. Malformed selections,
mixed authority failures and exhausted allowance still fail closed.
That validated quote-only outcome sets a private quotation-integrity hint for the
next synthesis/audit in the same provider execution. It asks for paraphrases
unless the user explicitly needs verbatim text. Raw rejected prose and model
verdict notes are not carried; model JSON cannot set this hint. The hint grants
no tools or allowance, never appears in provider/public results, and resets with
each new execution rather than becoming hidden durable Run state.

A completed private response with bounded invalid JSON can request one syntax
repair in the same execution, using the original native turn allowance. The
whole invalid response is discarded, including any apparent plan or explanation.
Only a trusted strict-JSON hint reaches the next private passes; repeated syntax
failures stop rather than creating an indefinite retry loop. Valid JSON with
forged records, provider truncation, cancellation and stale SQL authority do not
use this repair. A known addressed/limited request with an empty witness list
requires revision after every supplied row is validated, never acceptance or an
automatic conversion into a satisfied constraint.

Automatically appended missing citations use separate paragraphs so each can
bind to its own source during auditing. Existing prose is not rewritten, and
genuine mixed-source single-witness blocks remain invalid.

Supported selected OpenAI, Anthropic and Google models use provider-native JSON
schemas for both private phases. The optional Core provider capability controls
this; unsupported providers retain the existing strict JSON parser. The schema
constrains protocol variants and field types, with a single transport wrapper,
but cannot establish factual support or authorize a source. Every result still
passes the same handle, witness, quotation, request-coverage and fresh-authority
checks. Models, reasoning settings and output limits are unchanged.

Native audits use required objects keyed by the exact server claim/request IDs.
They declare `kind: answer`, with a null `stop` for final intent or the documented
stop object for limitation intent. Runtime validation requires the audit to match
the synthesis disposition in either direction. Claim rows use a shared flat
schema to keep provider grammar size bounded. One shared enum constrains evidence
references to the actual shown passage IDs, including a publication-date witness.
With no evidence, both references and publication declarations are null-only.
Compatible support states, source identity and every witness are still checked
at runtime, rather than expanded into coupled alternatives for every claim.
The server derives selected blocks in original draft order; it never renders
comparison notes. Each claim key binds the complete original assertion; its
evidence ID must identify a passage actually supplied to that review. Native
comparison notes are bounded private explanations, not copied quotations or
additional evidence. Requiring an auxiliary excerpt to be transcribed exactly
caused revision loops without establishing entailment; the recorded passage IDs
and actual source checks remain the provenance boundary.

Canonical generated source links describe recorded source identity, not factual
page content. Unknown IDs, malformed fields and raw duplicate keys remain errors.
Unsupported providers retain the bounded legacy comparison format; previously
supported bound-excerpt forms keep their strict compatibility checks. Duplicate
raw JSON keys, including escaped aliases, fail before a value can overwrite a
prior verdict and are not eligible for syntax repair. Neither a comparison note
nor a positive model verdict proves that the complete answer follows.

When a known incomplete assessment also selects an invalid verbatim quotation,
both corrections return to the original native loop after the full structural
and source checks. This grants no new allowance or tool authority. Missing
objectives and exact quotations still must pass on the subsequent answer.

A discarded known negative claim with null evidence and a valid server-bound
comparison is treated only as a missing witness requiring revision, after every
row validates. The verdict is not changed or published. Retained or supported
null witnesses, unknown IDs and malformed comparison fields remain errors;
recovery requires the original remaining allowance and permitted tools.

Quotations actually displayed in the answer remain checked against their own
source passages. Exact quoted wording, case and internal punctuation remain
required. A single editorial terminal period or comma may follow ordinary
quotation style inside or outside the marks. That exception cannot consume a
word, number, question mark or exclamation mark from the source.
This includes substantial same-line German `„…“` and `„…”`
quotations, keeping multiple sentences within one quotation together during audit
selection. A substantial German opener left unclosed at the paragraph end
requires the existing quotation correction even when its words are accurate.
Inline/fenced code and quotes closed after a soft line break are not newly
classified as malformed. This is a bounded quotation check, not a general
multiline formatting or semantic-verification guarantee.

Source-cited blockquotes include factual words inside Markdown link labels in
the exact-text check. Reference-style links resolve against the complete selected
answer, while each selected passage remains bound to its own evidence. Ordinary
source markers and separate attribution footers after an explicitly closed quote
are not quoted words. An ambiguous title-only footer after unwrapped prose needs
an explicit `Source:` attribution prefix; otherwise its visible words remain part
of the quotation. Parsing is shared across selected blocks without sharing their
source authority.

Both phases also receive bounded completed current-Run read history: actual
opened windows and recorded link traversals, with omitted entries counted. This
is execution planning metadata, not page content, publication-date proof or a
new source of tool authority. Absence from the bounded history does not prove a
step was not performed. A request referencing a known claim discarded by the
audit requires revision; unknown or forged references remain errors.

The private audit also receives deterministic counts of the full displayed draft
to check explicit requested length constraints, including visible citation labels.
Whitespace-delimited counts suit spaced prose; Unicode segments offer a separate
diagnostic for other text. Neither defines a universal word convention, infers a
new limit or guarantees the model's judgment. Pruning can change the selected
answer, so the audit must assess that actual selection. Product limits are unchanged.

When shown evidence suffices but the draft lacks a required explanation or honest
limitation, the audit can request a revision through the existing native loop.
A valid assessment exposing unsupported selected claims or unresolved objectives
takes that same path. It cannot publish a bare span selection without assessments
or change the synthesis disposition in either direction. In particular, an audit
cannot turn a confident answer into a limitation using a private gap note: a new
synthesis must formulate the public limitation before a matching audit can retain it.
An exact valid-stop limitation with no selected spans also returns constant
validation feedback instead of publishing an empty answer. Neither path renders
the audit's private notes, grants a tool plan or increases the remaining turn
allowance. The next candidate passes the same source checks. These recovery paths
require the original continuation permission and an enabled managed tool; exhausted
allowances, stale ownership and cancellation still fail closed. This makes
correction expressible; identifying missing or unsupported meaning remains a
fallible model judgment.

A validated closed revision reason (missing objective, unsupported claim,
missing limitation or unverified publication) remains available to the next private synthesis and audit
in that provider execution. It is independent of quotation/protocol correction,
is reset for a new execution and is omitted from public provider results.
Native audit instructions request a bounded comparison note rather than copying
an obsolete Markdown excerpt. Exact source and displayed-quotation checks remain.
Unverified-publication feedback specifically requests a shown article-bound date
or an explicit scoped limitation; it does not authorize a URL-derived date.

Recorded research navigation can satisfy an instruction to start with a page and
follow its link without adding an unrequested answer-opening sentence or citation
to the starting page. That history establishes completed steps, never unseen page
facts. Citing a page uses its exact recorded source link; it does not require a
verbatim quotation unless requested. Scope checks also distinguish a positive
statement about new output from an unstated guarantee about unchanged input.

Fresh authority checks do not enlarge the evidence; no third private pass follows
within that candidate decision. Direct continuations and zero-passage limitations
skip this additional request.
The review uses the selected model and existing settings. Providers implementing
`supportsFinalCandidatePolicy(model)` can review a draft before their existing
tool loop ends, including after an accepted search returns no sources. The policy
can finalize a grounded answer or limitation, or request a validated continuation.
That continuation preserves the native transcript and consumes the existing turn
allowance. The original model chooses and invokes the actual tools; the policy
does not fetch pages itself. A search continuation reuses the selected canonical
search's filters and result limit, changing only its query. Read continuations use
authorized source references and recorded links. This validates the suggested plan;
the subsequent model-generated tool calls still use ordinary tool validation.
The supplied search plan uses the parent-bound refinement form, so executing that
plan preserves filters at the application boundary rather than asking the model
to copy them. A model can still choose an independent search; task compliance
continues to require checking the actual execution.
User-scope compliance and source-language accuracy require answer-quality testing.
Historical cited evidence is reviewed without authorizing a retrieval continuation;
an unrelated greeting does not trigger a review merely because sources exist in history.

Continuations consume the provider's existing turn allowance. There is no separate
web continuation count or research stopwatch. The policy may request further reading
until the original task is fulfilled or existing limits prevent it. It does not
establish a new Run-wide budget or durable research engine; approval/recovery retains
the existing execution behavior and accepted retrieval replay rules. Each subsequent
candidate receives a fresh review.
Internal review requests have no tools or recursive final-candidate hook. Discarded
answer text is withheld, while tool progress and preserved nontext content remain.
Review latency and usage count as model work. The pruning decision adds one private
selected-model request for each evidence-backed synthesized candidate. It is a
fallible correction, not an independent semantic guarantee.

Anthropic streaming and buffered calls preserve explicit `maxTokens`, including
private review calls. The existing manual-thinking minimum still applies to older
models. Known adaptive models also receive explicit `low`, `medium`, or `high`
effort; other levels keep their existing provider behavior. Output limits include
thinking tokens. Exhausting that allowance before answer JSON fails closed rather
than silently raising the requested limit or delivering partial reasoning as an answer.
Google buffered and streaming calls likewise honor explicit `requireCompleteOutput`:
truncated turns fail before private review, tool dispatch or publication. Calls
without that strict flag retain their existing behavior.

If every returned literal-find occurrence is inside URL text, an optional
`navigationGuidance` explains that the URL does not verify document facts. When
retained lines remain, `suggestedNextAction` offers a cached opening immediately
after the earliest matched line. It preserves exact matches and source identity;
the model still decides whether that read is relevant and permitted. This is
navigation guidance, not publication-date detection or another provider request.

Witnesses normally copy opaque source IDs. An exact recorded URL used in that field
can resolve only to one distinct source ID in the actual supplied passages; ambiguous,
unshown or altered URL aliases fail closed. This does not add authority from a source
inventory, translated URL or unread capture.

A malformed private continuation receives constant validation feedback only when
its requested tool is enabled and the existing native allowance remains. Its
invalid arguments are never executed or echoed as a tool plan. Disabled tools,
unknown plan kinds, stale authority and cancellation still fail closed.

OpenAI Responses, Anthropic and Gemini adapters support this policy, including the
corresponding Azure Responses/Messages adapters. Other adapters retain the existing
single grounding completion and must not advertise the continuation capability.
A user-provided URL alone does not justify a paid review. Ordinary mechanical
URL/quotation repair remains available for mixed-tool answers without claiming
managed provenance for ordinary links.

This combines model-based grounding with provenance and quotation-fidelity checks,
not a general fact checker or an independent guarantee of truth.
Bounded review evidence reserves broader actually shown page windows alongside
recent find results, so repeated small matches cannot displace all article text.
The twelve-source citation bound is separate from the twenty-four-excerpt bound.
Repeated text is deduplicated only within the same immutable capture and retained
line range; refresh captures remain distinct. Neither selection nor recovery
promotes unread capture text into evidence.
New extracted-page captures omit literal inline Markdown image data payloads
before text bounds are applied. Alt text, ordinary links and line boundaries
remain; code examples, ambiguous syntax, search snippets and older saved captures
are unchanged. This keeps decorative image bytes from displacing readable text
without changing the source identity or introducing an image-reading capability.
Ordinary quotation checks cover source-linked paragraphs. Private audit blocks
also check substantial direct quotations against their explicitly bound, actually
shown source, including when the eventual link is in another paragraph. These
checks do not establish paraphrase entailment or validate every short quotation.
Search snippets remain usable evidence and a truthful uncited abstention remains
possible. Exact witnesses establish that passages were available; the model's
judgment about their support can still be wrong and requires quality evaluation.
Ordinary links explicitly supplied by the user or returned by canonical completed
legacy tools remain usable in mixed-tool answers and authorized follow-up history.
  Those links do not become managed captures or entries in View sources. Failed
calls, model-authored tool items and arbitrary tool arguments do not establish
link authority. Context inspection is bounded; extremely large or deeply nested
legacy result tails may remain unavailable for automatic validation.
Legacy-only answers keep their existing behavior. Custom LLM providers must
explicitly implement `supportsToolFreeCompletion(model)` before GAIA can use them
for correction. Providers with implicit native research tools fail closed here.
Azure deployments selecting the Chat Completions API cannot perform this strict
grounding completion and fail closed. Use a Responses or Messages deployment for
managed web grounding. Ordinary Azure Chat Completions and legacy tools retain
their existing behavior.

`message.completed` remains the pre-save streaming event. `run.completed` can include
the canonical saved `message`; clients should use it, or result lookup, to hydrate
saved metadata. History and recovery return the same metadata without searching again.
Client-submitted metadata is not accepted as trusted evidence.

React exposes View sources in the message overflow menu, including voice task-result
cards. Source actions do not depend on showing tool details. Tool activity contains
compact arguments/results, not extracted page bodies. Older clients continue to
display normal Markdown links.

Sources may include an optional `faviconUrl` recorded with the provider result.
Tavily search requests favicon metadata; extraction adapters also accept it when
returned, including Firecrawl's `metadata.favicon`. Custom providers can supply the
same optional field on `WebProviderDocument`. No icon is required to accept a page.
GAIA normalizes relative provider icons against the page and retains only bounded
public HTTPS URLs without credentials or sensitive query parameters. Saved source
decoration must match its immutable capture, just like the title and page URL.
No schema migration or configuration switch is needed for this optional field.

React displays a small site icon beside each page and a theme-aware globe while
loading, when unavailable, or after an image fails. A grouped opened page can use
the icon from its search observation. Icons load lazily only inside the open
Sources dialog, with no referrer and anonymous cross-origin requests; a site that
does not permit that image request also gets a globe. GAIA does not guess icon URLs, proxy
site images, or send domains to another favicon lookup service. Titles, links,
cited grouping and Opened/Search result labels remain independent of decoration.
Older saved messages without icon metadata keep working and are not backfilled.
Android, iOS and Windows preserve the same optional metadata and show native site
icons or a theme-aware globe inside Sources. Their isolated image loaders avoid
GAIA session credentials and persistent content caching; unsupported image formats,
redirects and unavailable images fall back to the globe. Bot and CLI
text output retains ordinary links; platform-native link previews remain under
the platform's control. Older consumers may ignore this optional decoration.

## Testing a provider

Fixture tests cover authorization, cancellation, provider failures, stale workers,
immutable captures, source retention, and UI mapping. The opt-in live harness under
`packages/backend-core/test/acceptance/web` uses isolated resources and a persistent
spending reservation ledger. Use the fixture suite for CI. Run the live harness only with a test provider account and an explicit spending limit.
