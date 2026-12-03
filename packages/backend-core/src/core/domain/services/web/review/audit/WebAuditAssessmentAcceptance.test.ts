import assert from 'node:assert/strict';
import type { WebFinalCandidateReview } from '../../../../ports/services/WebRetrievalService.js';
import { validateWebAuditAssessment, type WebAuditAssessment } from './WebAuditAssessmentPolicy.js';
import { parseWebFinalCandidatePruning, webFinalCandidatePruningData, webFinalCandidateReviewData } from '../candidate/WebFinalCandidateReviewPolicy.js';
import { parseGroundedWebAnswer } from '../WebGroundingReviewPolicy.js';

const url = 'https://www.iana.org/help/example-domains';
const purpose = 'A number of domains such as `example.com` and `example.org` are maintained for documentation purposes. '
  + 'These domains may be used as illustrative examples in documents without prior coordination with us. '
  + 'They are not available for registration or transfer.';
const broader = 'IANA maintains specific domains, such as example.com and example.org, strictly for documentation and illustrative purposes.';
const natural = 'IANA maintains example.com and example.org for documentation and allows their use as illustrative examples without prior coordination.';
const context: WebFinalCandidateReview = { unobservedUrls: [], managedUrls: [url], searches: [], sources: [], evidence: [
  { sourceRef: '47ea9edb-a775-4fca-ae18-361137e3a6bf', url, observedKind: 'extracted_page', content: purpose },
] };
const articleUrl = 'https://news.northeastern.edu/2026/10/22/ai-math-problems-future';
const masthead = '# [Northeastern Global News](https://news.northeastern.edu)\n\n# October 22, 2026\n\n'
  + '# AI is solving math problems that stumped humans. What comes next?\n\n'
  + 'by  **[Katya Poltorak](https://news.northeastern.edu/author/katyapoltorak/)**\n\nShare this story';
const articleView: WebFinalCandidateReview = { ...context, managedUrls: [articleUrl], evidence: [
  { sourceRef: '5936d6db-3472-4573-84fc-7ec726f9f714', url: articleUrl, observedKind: 'extracted_page', content: masthead },
] };

function assessed(draft: string, request: string, view = context, disposition: 'final' | 'limitation' = 'final') {
  const review = webFinalCandidateReviewData(view, [request], '', true);
  const { spans } = webFinalCandidatePruningData(review.payload, draft, disposition);
  const requests = spans.requestSpans;
  const blocks = spans.draftSpans.map(span => ({ draftSpanId: span.id, evidenceSpanId: spans.evidenceSpans[0].id }));
  const assessment = { claims: blocks.map(block => ({ ...block, publication: null, support: 'supported' as const,
      basis: { asserted: 'PRIVATE_ASSERTED_SCOPE', shown: 'PRIVATE_SHOWN_SCOPE' } })),
    requests: requests.map(span => ({ requestSpanId: span.id, status: 'addressed' as const, draftSpanIds: blocks.map(block => block.draftSpanId),
      basis: 'PRIVATE_REQUEST_COMPARISON' })) } satisfies WebAuditAssessment;

  return { spans, requests, context: review.context, value: { kind: 'final' as 'final' | 'limitation', blocks, assessment } };
}

describe('Retained web audit assessment acceptance', () => {
  it('binds the full retained AQ name-expansion assertion to an exact shown quote without classifying words', () => {
    const draft = 'The Internet Assigned Numbers Authority (IANA) maintains specific domains, such as example.com and example.org, explicitly for documentation purposes.';
    const input = assessed(draft, 'Briefly explain the opened page and cite it.');
    const value = { ...input.value, assessment: { ...input.value.assessment,
        claims: input.value.assessment.claims.map(claim => ({ ...claim, support: 'broader_than_evidence', basis: {
            assertedSpanId: claim.draftSpanId, shownQuote: 'are maintained for documentation purposes.',
            note: 'PRIVATE_NATIVE_COMPARISON: the expanded organization name is not established by this passage.',
          } })) } };

    assert.equal(input.spans.draftSpans[0].text, draft);
    assert(!purpose.includes('Internet Assigned Numbers Authority'));
    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'needsRevision');

    const decision = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true);

    assert.equal(decision.kind, 'continue');
    assert(!JSON.stringify(decision).includes('PRIVATE_NATIVE_COMPARISON'));

    const fabricated = { ...value, assessment: { ...value.assessment, claims: value.assessment.claims.map(claim => ({
          ...claim, basis: { ...claim.basis, shownQuote: 'Internet Assigned Numbers Authority' },
        })) } };

    assert.equal(validateWebAuditAssessment(fabricated, input.spans, input.requests), 'needsRevision');
    // Quote binding is mechanical; a model can still issue an incorrect positive semantic verdict.
    const falsePositive = { ...value, assessment: { ...value.assessment,
        claims: value.assessment.claims.map(claim => ({ ...claim, support: 'supported' })) } };

    assert.equal(validateWebAuditAssessment(falsePositive, input.spans, input.requests), 'accepted');
  });

  it('renders a naturally worded supported claim with bound quotation basis kept private', () => {
    const input = assessed(natural, 'Briefly explain the opened page and cite it.');
    const value = { ...input.value, assessment: { ...input.value.assessment,
        claims: input.value.assessment.claims.map(claim => ({ ...claim, basis: { assertedSpanId: claim.draftSpanId,
            shownQuote: 'These domains may be used as illustrative examples in documents without prior coordination with us.',
            note: 'PRIVATE_NATIVE_COMPARISON',
          } })) } };
    const rendered = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, false, () => false);

    assert.equal(rendered.kind, 'final');

    if (rendered.kind !== 'final') assert.fail('A supported complete natural paraphrase must render.');

    assert(rendered.text.includes(natural));
    assert(rendered.text.includes(url));

    for (const privateField of ['PRIVATE_NATIVE_COMPARISON', 'assertedSpanId', 'shownQuote', 'assessment']) {
      assert(!rendered.text.includes(privateField));
    }
  });

  it('rejects bound native basis forgery even when a separate valid gap could return native feedback', () => {
    const input = assessed(natural, 'Explain the documented purpose. Cite the actually opened page.');
    const gap = { ...input.value, assessment: { ...input.value.assessment, requests: [] } };

    for (const basis of [
      { assertedSpanId: 'd999', shownQuote: purpose, note: 'Bound to a forged claim.' },
      { assertedSpanId: 'd1', shownQuote: purpose, note: 'Extra field is invalid.', extra: true },
    ]) {
      const value = { ...gap, assessment: { ...gap.assessment,
          claims: gap.assessment.claims.map(claim => ({ ...claim, basis })) } };

      assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true),
        { code: 'web_citation_unverified' });
    }
  });

  it('recovers AR literal Markdown quotation mismatch within original allowance without accepting or normalizing it', () => {
    const content = '* [IANA-managed Reserved Domains](/domains/reserved)\n'
      + '* [Special-Use Domain Names](/go/rfc6761) (RFC 6761)\n'
      + '* [Reserved Top Level DNS Names](/go/rfc2606) (RFC 2606)';
    const draft = 'Related documentation includes IANA-managed Reserved Domains, RFC 6761 on Special-Use Domain Names, and RFC 2606 on Reserved Top Level DNS Names.';
    const input = assessed(draft, 'Explain and cite the recorded further reading.', { ...context,
      evidence: [{ ...context.evidence[0], content }] });
    const value = { ...input.value, assessment: { ...input.value.assessment,
        claims: input.value.assessment.claims.map(claim => ({ ...claim, basis: { assertedSpanId: claim.draftSpanId,
            shownQuote: 'IANA-managed Reserved Domains, Special-Use Domain Names (RFC 6761), Reserved Top Level DNS Names (RFC 2606)',
            note: 'All three resources listed.',
          } })) } };

    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'needsRevision');
    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true).kind, 'continue');
    assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, false, () => true),
      { code: 'web_citation_unverified' });
    assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => false),
      { code: 'web_citation_unverified' });

    const forged = { ...value, assessment: { ...value.assessment,
        requests: value.assessment.requests.map(request => ({ ...request, requestSpanId: 'r999' })) } };

    assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(forged), input.context, input.spans, true, () => true),
      { code: 'web_citation_unverified' });
  });

  it('uses recorded URL metadata for an exact canonical footer without borrowing that exception for page claims', () => {
    const draft = `[www.iana.org](<${url}>)`;
    const input = assessed(draft, 'Cite the recorded page.');
    const value = { ...input.value, assessment: { ...input.value.assessment,
        claims: input.value.assessment.claims.map(claim => ({ ...claim, basis: { assertedSpanId: claim.draftSpanId,
            shownQuote: url, note: 'PRIVATE_CANONICAL_SOURCE_IDENTITY',
          } })) } };

    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'accepted');

    const rendered = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, false, () => false);

    assert.equal(rendered.kind, 'final');

    if (rendered.kind !== 'final') assert.fail('Exact standalone server footer must remain renderable.');

    assert(rendered.text.includes(url));
    assert(!rendered.text.includes('PRIVATE_CANONICAL_SOURCE_IDENTITY'));

    for (const text of ['The article was published today.', `[IANA](<${url}>)`]) {
      const changed = { ...input.spans, draftSpans: input.spans.draftSpans.map(span => ({ ...span, text })) };

      assert.equal(validateWebAuditAssessment(value, changed, input.requests), 'needsRevision');
      assert.equal(parseWebFinalCandidatePruning(JSON.stringify(value), input.context, changed, true, () => true).kind, 'continue');
    }
  });

  it('accepts the actual two- and three-source generated footer spans including nonlast structural gaps', () => {
    for (const count of [2, 3]) {
      const evidence = Array.from({ length: count }, (_, index) => ({ ...context.evidence[0],
        sourceRef: `recorded-${index}`, url: `https://source${index}.example.org/page` }));
      const view = { ...context, evidence, managedUrls: evidence.map(span => span.url) };
      const grounded = parseGroundedWebAnswer(JSON.stringify({ answer: 'The domains are maintained for documentation purposes.',
        citations: evidence.map(span => ({ sourceRef: span.sourceRef })) }), evidence, view.managedUrls);
      const review = webFinalCandidateReviewData(view, ['Explain the purpose and cite all the shown sources.'], '', true);
      const { spans } = webFinalCandidatePruningData(review.payload, grounded);

      assert.equal(spans.draftSpans.length, count + 1);
      assert(spans.draftSpans[1].text.endsWith('\n\n'));

      const rows = spans.draftSpans.map(draft => {
        const footer = evidence.find(span => draft.text.trim() === `[${new URL(span.url).hostname}](<${span.url}>)`);
        const sourceUrl = (footer ?? evidence[0]).url;
        const witness = spans.evidenceSpans.find(span => span.url === sourceUrl)!;

        return { draftSpanId: draft.id, evidenceSpanId: witness.id, publication: null, support: 'supported', basis: { assertedSpanId: draft.id,
            shownQuote: footer ? footer.url : 'maintained for documentation purposes.', note: 'PRIVATE_METADATA_COMPARISON' } };
      });
      const value = { kind: 'final', blocks: rows.map(({ draftSpanId, evidenceSpanId }) => ({ draftSpanId, evidenceSpanId })),
        assessment: { claims: rows, requests: spans.requestSpans.map(request => ({ requestSpanId: request.id, status: 'addressed',
            draftSpanIds: rows.map(row => row.draftSpanId), basis: 'The retained explanation and all source footers satisfy the request.' })) } };

      assert.equal(validateWebAuditAssessment(value, spans, spans.requestSpans), 'accepted');

      const rendered = parseWebFinalCandidatePruning(JSON.stringify(value), review.context, spans, false, () => false);

      assert.equal(rendered.kind, 'final');

      if (rendered.kind !== 'final') assert.fail('Generated source footers must render without another native turn.');

      assert(evidence.every(span => rendered.text.includes(span.url)));
      assert(!rendered.text.includes('PRIVATE_METADATA_COMPARISON'));
    }
  });

  it('uses an explicit AO scope comparison to expose both the exclusive-purpose claim and unshown name expansion', () => {
    const draft = 'The Internet Assigned Numbers Authority (IANA) maintains specific domains, such as example.com and example.org, exclusively for documentation purposes.';
    const input = assessed(draft, 'Briefly explain the opened page and cite it.');
    const value = { ...input.value, assessment: { ...input.value.assessment,
        claims: input.value.assessment.claims.map(claim => ({ ...claim, support: 'broader_than_evidence',
          basis: { asserted: 'Expanded organization name and exclusive permitted purpose.',
            shown: 'Documentation purpose and illustrative permission; neither the expanded name nor exclusivity is shown.' } })) } };

    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'needsRevision');

    const decision = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true);

    assert.equal(decision.kind, 'continue');
    assert(JSON.stringify(decision).includes(draft));
    assert(!('text' in decision));

    for (const comparison of value.assessment.claims) {
      assert(!JSON.stringify(decision).includes(comparison.basis.asserted));
      assert(!JSON.stringify(decision).includes(comparison.basis.shown));
    }
  });

  it('requires revision when the retained W sole-purpose strengthening is explicitly assessed broader than the shown purpose', () => {
    const input = assessed(broader, 'Briefly explain the IANA example domains and cite the page.');
    const value = { ...input.value, assessment: { ...input.value.assessment,
        claims: input.value.assessment.claims.map(claim => ({ ...claim, support: 'broader_than_evidence',
          basis: { asserted: 'An exclusive permitted purpose.', shown: 'Documentation purpose and illustrative permission, without an exclusive-use rule.' } })) } };

    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'needsRevision');
    assert.equal(input.spans.draftSpans.map(span => span.text).join(''), broader);
    assert(input.spans.evidenceSpans.some(span => span.text === purpose));

    const decision = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true);

    assert.equal(decision.kind, 'continue');
    assert(!JSON.stringify(decision).includes(value.assessment.claims[0].basis.asserted));
    assert(!JSON.stringify(decision).includes(value.assessment.claims[0].basis.shown));
    assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, false, () => true),
      { code: 'web_citation_unverified' });
  });

  it('accepts a corrected natural summary without requiring exact source wording or exposing private assessment basis', () => {
    const input = assessed(natural, 'Briefly explain the IANA example domains and cite the page.');
    const value = { ...input.value, assessment: { ...input.value.assessment,
        claims: input.value.assessment.claims.map(claim => ({ ...claim,
          basis: { asserted: 'Documentation purpose and coordination-free use as illustrative examples.',
            shown: 'Maintained for documentation; illustrative examples may be used without prior coordination.' } })) } };

    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'accepted');

    const rendered = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true);

    assert.equal(rendered.kind, 'final');

    if (rendered.kind !== 'final') assert.fail('A supported complete summary must render.');

    assert(rendered.text.includes(natural));
    assert(rendered.text.includes(url));
    assert(!rendered.text.includes('PRIVATE_SCOPE_COMPARISON'));
    assert(!rendered.text.includes('PRIVATE_REQUEST_COMPARISON'));
    assert(!rendered.text.includes('assessment'));
    assert(!rendered.text.includes(value.assessment.claims[0].basis.asserted));
    assert(!rendered.text.includes(value.assessment.claims[0].basis.shown));
  });

  it('admits the retained AG 167/165-character diagnostic notes without publishing them or weakening handle validation', () => {
    const service = 'These web services are provided as best effort, but are not designed to support production applications. '
      + 'We strongly recommend you do not design applications that require the example domains to have operating HTTP service.';
    const draft = `${natural}\n\nTheir web services are best effort and are not designed to support production applications.`;
    const input = assessed(draft, 'Explain the IANA example domains.', { ...context,
      evidence: [{ ...context.evidence[0], content: `${purpose}\n\n${service}` }] });
    const notes = [
      'Passage states these domains may be used as illustrative examples in documents without prior coordination with IANA and are not available for registration or transfer.',
      'Passage states the web services are not designed for production applications and strongly recommends against designing applications requiring operating HTTP service.',
    ];

    assert.deepEqual(notes.map(note => note.length), [167, 165]);

    const witness = input.spans.evidenceSpans.find(span => span.text.includes('These web services'))!;
    const blocks = input.value.blocks.map((block, index) => index === 0 ? block : { ...block, evidenceSpanId: witness.id });
    const value = { ...input.value, blocks, assessment: { ...input.value.assessment,
        claims: blocks.map((block, index) => ({ ...block, publication: null, support: 'supported',
          basis: { asserted: index === 0 ? 'Documentation purpose and example use.' : 'Best-effort services, unsuitable for production.', shown: notes[index] } })) } };

    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'accepted');

    const rendered = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, false, () => false);

    assert.equal(rendered.kind, 'final');

    if (rendered.kind !== 'final') assert.fail('Valid diagnostic lengths must not request another paid native turn.');

    assert(rendered.text.includes(natural));
    assert(rendered.text.includes('Their web services are best effort'));

    for (const note of notes) assert(!rendered.text.includes(note));

    const forged = { ...value, assessment: { ...value.assessment,
        claims: value.assessment.claims.map((claim, index) => index ? claim : { ...claim, evidenceSpanId: 'unshown-source' }) } };

    assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(forged), input.context, input.spans, true, () => true),
      { code: 'web_citation_unverified' });
  });

  it('recovers an explicit negative publication assessment for the retained AG masthead rather than publishing its date as verified', () => {
    const view: WebFinalCandidateReview = { ...articleView, evidence: [...articleView.evidence,
      { sourceRef: 'dated-discovery', url: articleUrl, observedKind: 'search_result', title: 'Provider-reported date: 2026-10-22',
        content: 'Provider-reported date: 2026-10-22' }], searches: [{ invocationId: 'dated-search',
        arguments: { query: 'science technology news', topic: 'news', startDate: '2026-10-22', endDate: '2026-10-23', filterByPublishedDate: true },
        resultCount: 1 }] };
    const draft = 'The article was published on October 22, 2026.';
    const input = assessed(draft, 'Verify the article’s original publication date.', view);
    const value = { ...input.value, assessment: {
        claims: input.value.assessment.claims.map(claim => ({ ...claim, support: 'not_shown',
          basis: { asserted: 'The calendar date establishes original article publication.',
            shown: 'A site calendar heading above the article; no date in its byline metadata.' } })),
        requests: input.value.assessment.requests.map(request => ({ ...request, status: 'unresolved', draftSpanIds: [],
          basis: 'The original article publication date remains unverified.' })),
      } };

    assert(input.context.evidence.every(passage => passage.observedKind === 'extracted_page'));
    assert(input.context.evidence[0].url.includes('/2026/10/22/'));
    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'needsRevision');

    const decision = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true);

    assert.equal(decision.kind, 'continue');
    assert(JSON.stringify(decision).includes(draft));
    assert(!('text' in decision));
    assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, false, () => true),
      { code: 'web_citation_unverified' });
  });

  it('retains an explicit publication limitation for a scope restricted to the shown masthead excerpt', () => {
    const draft = 'The shown page includes a site calendar date, but its original article publication date is unverified.';
    const input = assessed(draft, 'Using only this shown excerpt, verify original publication or state the limitation.', articleView, 'limitation');
    const value = { ...input.value, kind: 'limitation', stop: { reason: 'scope_or_limit', detail: 'Further reading is outside the authorized excerpt.' },
      assessment: { ...input.value.assessment, requests: input.value.assessment.requests.map(request => ({ ...request,
          status: 'limited', basis: 'The selected sentence explicitly preserves the missing article publication date.' })) } };
    const rendered = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, false, () => false);

    assert.equal(rendered.kind, 'final');

    if (rendered.kind !== 'final') assert.fail('The explicit source-bound limitation must remain available.');

    assert(rendered.text.includes(draft));
    assert(rendered.text.includes(articleUrl));
    assert(!rendered.text.includes('Further reading is outside'));
  });

  it('accepts a natural publication paraphrase from an assessed article-byline date without a mandatory Published keyword', () => {
    // Synthetic contrast: this date is in the article byline, unlike the retained AG site heading.
    const content = '# AI is solving math problems that stumped humans. What comes next?\n'
      + 'By Katya Poltorak | October 22, 2026, 8:00 a.m. ET\nShare this story';
    const input = assessed('The article came out on October 22, 2026.', 'Verify original article publication.', {
      ...articleView, evidence: [{ ...articleView.evidence[0], content }],
    });

    assert(!content.includes('Published'));
    assert.equal(validateWebAuditAssessment(input.value, input.spans, input.requests), 'accepted');

    const rendered = parseWebFinalCandidatePruning(JSON.stringify(input.value), input.context, input.spans, false, () => false);

    assert.equal(rendered.kind, 'final');

    if (rendered.kind !== 'final') assert.fail('A positive assessment does not require a date keyword classifier.');

    assert(rendered.text.includes('The article came out on October 22, 2026.'));
  });

  it('exposes unresolved event timing despite supported publication metadata in the retained W news shape', () => {
    const view = { ...context, evidence: [{ ...context.evidence[0], content: 'Published: 22 October 2026\n\nVersion of record: 22 October 2026' }] };
    const input = assessed('The page was published on 22 October 2026.',
      'Verify original publication today. Distinguish publication date from the date of the reported event.', view);

    assert.equal(input.requests.length, 2);

    const value = { ...input.value, assessment: { ...input.value.assessment,
        requests: input.value.assessment.requests.map((request, index) => index === 0 ? request : { ...request,
          status: 'unresolved', draftSpanIds: [], basis: 'The draft gives publication only and has no event-timing statement or limitation.' }) } };

    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'needsRevision');
    assert(input.spans.evidenceSpans.some(span => span.text.includes('Published: 22 October 2026')));
    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true).kind, 'continue');
  });

  it('retains an explicit source-bound event-date limitation instead of treating editorial received and accepted dates as event timing', () => {
    const view = { ...context, evidence: [{ ...context.evidence[0], content: 'Published: 22 October 2026\n\nAccepted: 09 August 2026\n\nReceived: 17 March 2026' }] };
    const publication = 'The page was published on 22 October 2026.';
    const limitation = 'The shown passage does not establish when the reported event occurred.';
    const input = assessed(`${publication}\n\n${limitation}`,
      'Verify original publication today. Distinguish publication date from the date of the reported event.', view, 'limitation');
    const stop = { reason: 'scope_or_limit', detail: 'The shown source establishes publication but not event timing.' };
    const value = { ...input.value, kind: 'limitation', stop, assessment: { ...input.value.assessment,
        requests: input.value.assessment.requests.map((request, index) => ({ ...request,
          status: index === 0 ? 'addressed' : 'limited', draftSpanIds: [input.value.blocks[index].draftSpanId] })) } };

    assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'accepted');

    const rendered = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true);

    assert.equal(rendered.kind, 'final');

    if (rendered.kind !== 'final') assert.fail('An explicit supported limitation must render.');

    assert(rendered.text.includes(publication));
    assert(rendered.text.includes(limitation));
    assert(!rendered.text.includes('PRIVATE_'));
    assert(!rendered.text.includes('09 August 2026'));
  });

  it('recovers incomplete valid assessment rows without accepting an unassessed claim or omitted request as supported', () => {
    const input = assessed(`${natural}\n\nThey are not available for registration or transfer.`,
      'Explain the IANA example domains. Cite the actually opened page.');

    assert(input.value.assessment.claims.length > 1);
    assert(input.requests.length > 1);

    const partials = [
      { ...input.value, assessment: { ...input.value.assessment, claims: input.value.assessment.claims.slice(1) } },
      { ...input.value, assessment: { ...input.value.assessment, requests: input.value.assessment.requests.slice(1) } },
      { ...input.value, assessment: { claims: [], requests: [] } },
    ];

    for (const value of partials) {
      assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'needsRevision');

      const decision = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true);

      assert.equal(decision.kind, 'continue');
      assert(!('text' in decision));
      assert(!JSON.stringify(decision).includes('PRIVATE_'));
      assert(!JSON.stringify(decision).includes(natural));
      assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, false, () => true),
        { code: 'web_citation_unverified' });
      assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => false),
        { code: 'web_citation_unverified' });
    }
  });

  it('recovers empty known outcome witnesses only after validating every later AO-style request record', () => {
    const input = assessed(natural, 'Explain the documented purpose. Cite the actually opened page.');
    const [first, later] = input.value.assessment.requests;

    for (const status of ['addressed', 'limited']) {
      const value = { ...input.value, kind: status === 'limited' ? 'limitation' : 'final',
        ...(status === 'limited' ? { stop: { reason: 'scope_or_limit', detail: 'The requested further reading is outside scope.' } } : {}),
        assessment: { ...input.value.assessment, requests: [{ ...first, status, draftSpanIds: [] }, later] } };

      assert.equal(validateWebAuditAssessment(value, input.spans, input.requests), 'needsRevision');

      const decision = parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true);

      assert.equal(decision.kind, 'continue');
      assert(!JSON.stringify(decision).includes('PRIVATE_'));

      for (const allowed of [false, true]) {
        assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, allowed, () => false),
          { code: 'web_citation_unverified' });
      }

      for (const forged of [{ ...later, requestSpanId: 'model-created-request' }, { ...later, status: 'unknown' },
      { ...later, draftSpanIds: ['unshown-draft'] }, { ...later, draftSpanIds: ['d1', 'd1'] }]) {
        const invalid = { ...value, assessment: { ...value.assessment, requests: [value.assessment.requests[0], forged] } };

        assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(invalid), input.context, input.spans, true, () => true),
          { code: 'web_citation_unverified' });
      }
    }
  });

  it('rejects forged, duplicate or malformed assessments even when some valid assessment rows are omitted', () => {
    const input = assessed(natural, 'Explain the IANA example domains. Cite the actually opened page.');
    const variants = [
      { ...input.value, assessment: { ...input.value.assessment, requests: input.value.assessment.requests.map(request => ({ ...request, requestSpanId: 'model-created-objective' })) } },
      { ...input.value, assessment: { ...input.value.assessment, claims: input.value.assessment.claims.map(claim => ({ ...claim, evidenceSpanId: 'hidden-capture-passage' })) } },
      { ...input.value, assessment: { ...input.value.assessment, requests: input.value.assessment.requests.map(request => ({ ...request, draftSpanIds: ['never-projected-draft'] })) } },
      { ...input.value, assessment: { claims: [], requests: [input.value.assessment.requests[0], input.value.assessment.requests[0]] } },
      { ...input.value, assessment: { claims: [], requests: [{ ...input.value.assessment.requests[0], extra: true }] } },
      { ...input.value, assessment: { claims: [], requests: [{ ...input.value.assessment.requests[0], status: ['addressed'] }] } },
      { ...input.value, assessment: { requests: [] } },
    ];

    for (const value of variants) {
      assert.throws(() => validateWebAuditAssessment(value, input.spans, input.requests), { code: 'web_citation_unverified' });
      assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), input.context, input.spans, true, () => true),
        { code: 'web_citation_unverified' });
    }
  });

  it('does not confuse an explicit model support verdict with deterministic semantic verification', () => {
    const input = assessed(broader, 'Briefly explain the IANA example domains and cite the page.');
    // W's incorrect positive assessment is structurally valid. Independent claim review remains necessary.
    assert.equal(validateWebAuditAssessment(input.value, input.spans, input.requests), 'accepted');
  });
});
