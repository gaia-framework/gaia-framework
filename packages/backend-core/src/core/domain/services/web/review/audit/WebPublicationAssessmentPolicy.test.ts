import assert from 'node:assert/strict';
import type { WebFinalCandidateReview } from '../../../../ports/services/WebRetrievalService.js';
import { validateWebAuditAssessment } from './WebAuditAssessmentPolicy.js';
import { parseWebFinalCandidatePruning, webFinalCandidatePruningData, webFinalCandidateReviewData } from '../candidate/WebFinalCandidateReviewPolicy.js';
import { unwrapWebReviewOutput, webReviewOutputSchema } from '../WebReviewOutputSchema.js';
import { z } from 'zod';

const url = 'https://publisher.example/2026/10/23/report';
const draft = `The report was originally published October 23, 2026. [Report](${url})`;
const request = 'Verify the original publication date from the opened article.';

function fixture(content: string, candidateText = draft, disposition: 'final' | 'limitation' = 'final') {
  const view: WebFinalCandidateReview = { unobservedUrls: [], managedUrls: [url], searches: [], sources: [], evidence: [
      { sourceRef: 'article', url, observedKind: 'extracted_page', content },
    ] };
  const review = webFinalCandidateReviewData(view, [request], candidateText, true);
  const audit = webFinalCandidatePruningData(review.payload, candidateText, disposition);
  const selected = audit.spans.evidenceSpans.at(-1)!;
  const publication = { role: 'original_publication', evidenceSpanId: selected.id, value: 'October 23, 2026' };
  const claims = audit.spans.draftSpans.map(span => ({ draftSpanId: span.id, evidenceSpanId: selected.id,
    support: 'supported', publication: { ...publication }, basis: { assertedSpanId: span.id, note: 'The dated URL supposedly establishes publication.' } }));
  const value = { kind: 'final', blocks: claims.map(({ draftSpanId, evidenceSpanId }) => ({ draftSpanId, evidenceSpanId })), assessment: {
      claims, requests: audit.spans.requestSpans.map(span => ({ requestSpanId: span.id, status: 'addressed',
        draftSpanIds: claims.map(claim => claim.draftSpanId), basis: 'The date is supposedly verified.' })),
    } };

  return { review, audit, value };
}

describe('Article-bound publication assessment', () => {
  for (const content of [
    '# A headline without a publication date',
    'Officials responded to the announcement. The article does not show its publication date.',
    '[Read the article](https://publisher.example/2026/10/23/report)',
  ]) it(`rejects the BI-style publication inference from a dated URL: ${content.slice(0, 30)}`, () => {
    const test = fixture(content);

    assert.equal(validateWebAuditAssessment(test.value, test.audit.spans, test.audit.spans.requestSpans), 'publication_unverified');

    const text = JSON.stringify(test.value);
    const decision = parseWebFinalCandidatePruning(text, test.review.context, test.audit.spans, true, () => true);

    assert.equal(decision.kind, 'continue');
    assert(decision.kind === 'continue' && decision.revisionReason === 'publication_unverified');
    assert(decision.kind === 'continue' && decision.instruction.includes('literal date witness'));
    assert.throws(() => parseWebFinalCandidatePruning(text, test.review.context, test.audit.spans, false, () => true),
      { code: 'web_citation_unverified' });
  });

  it('permits a separate actually shown publication header from the same immutable article', () => {
    const test = fixture('Published: October 23, 2026\n\nThe report explains the experiment.');

    test.value.assessment.claims.forEach(claim => { claim.publication.evidenceSpanId = test.audit.spans.evidenceSpans[0].id; });

    assert.equal(validateWebAuditAssessment(test.value, test.audit.spans, test.audit.spans.requestSpans), 'accepted');

    const decision = parseWebFinalCandidatePruning(JSON.stringify(test.value), test.review.context, test.audit.spans, true, () => true);

    assert(decision.kind === 'final' && decision.text.includes(url));
  });

  it('validates later rows before returning publication-gap feedback', () => {
    const test = fixture('An article with no publication date.');

    assert(test.value.assessment.claims.length > 1);

    test.value.assessment.claims.at(-1)!.publication.evidenceSpanId = 'unshown';

    assert.notEqual(test.value.assessment.claims[0].publication.evidenceSpanId, 'unshown');
    assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(test.value), test.review.context, test.audit.spans, true, () => true),
      { code: 'web_citation_unverified' });
  });

  it('allows dropping a known unsupported publication assertion while retaining an honest scoped limitation', () => {
    const text = 'The report was originally published October 23, 2026.\n\nThe opened article does not show an original publication date.';
    const test = fixture('An article without its original publication date.', text, 'limitation');

    assert.equal(test.value.assessment.claims.length, 2);

    const claims = test.value.assessment.claims.map((claim, index) => ({ ...claim,
      support: index === 0 ? 'not_shown' : 'supported', publication: index === 0 ? claim.publication : null }));
    const blocks = test.value.blocks.slice(1);
    const value = { ...test.value, kind: 'limitation', blocks,
      stop: { reason: 'scope_or_limit', detail: 'The requested original publication date is absent from the shown article.' },
      assessment: { claims, requests: test.value.assessment.requests.map(row => ({ ...row, status: 'limited',
          draftSpanIds: blocks.map(block => block.draftSpanId) })) } };

    assert.equal(validateWebAuditAssessment(value, test.audit.spans, test.audit.spans.requestSpans), 'accepted');

    const decision = parseWebFinalCandidatePruning(JSON.stringify(value), test.review.context, test.audit.spans, true, () => true);

    assert(decision.kind === 'final' && decision.text.includes('does not show an original publication date'));
    assert(decision.kind === 'final' && !decision.text.includes('October 23, 2026'));

    claims[0].publication!.evidenceSpanId = 'forged-discarded-witness';

    assert.throws(() => validateWebAuditAssessment(value, test.audit.spans, test.audit.spans.requestSpans), { code: 'web_citation_unverified' });
  });

  it('requires and preserves the declaration through the provider-native schema and decoder', () => {
    const inventory = { draftSpanIds: ['d1'], evidenceSpanIds: ['e1', 'e2'], requestSpanIds: [] };
    const publication = { role: 'original_publication', evidenceSpanId: 'e1', value: '23. Oktober 2026' };
    const claim = { keep: true, evidenceSpanId: 'e2', support: 'supported', publication: { ...publication }, basis: { note: 'The header supplies the date.' } };
    const decision = { kind: 'answer', stop: null, assessment: { claims: { d1: claim }, requests: {} } };
    const schema = z.fromJSONSchema(webReviewOutputSchema(inventory).schema);

    assert(schema.safeParse({ decision }).success);

    const decoded = JSON.parse(unwrapWebReviewOutput(JSON.stringify({ decision }), true, inventory));

    assert.deepEqual(decoded.assessment.claims[0].publication, publication);

    const { publication: _omitted, ...withoutDeclaration } = claim;
    const omitted = { ...decision, assessment: { claims: { d1: withoutDeclaration }, requests: {} } };

    assert(!schema.safeParse({ decision: omitted }).success);
    assert.throws(() => unwrapWebReviewOutput(JSON.stringify({ decision: omitted }), true, inventory), { code: 'web_citation_unverified' });
  });
});
