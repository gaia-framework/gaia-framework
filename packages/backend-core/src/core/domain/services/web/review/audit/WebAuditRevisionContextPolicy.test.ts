import assert from 'node:assert/strict';
import { inspectWebAuditAssessment } from './WebAuditAssessmentPolicy.js';
import { mergeWebAuditRevisionContext, type WebAuditRevisionContext } from './WebAuditRevisionContextPolicy.js';

const spans = {
  draftSpans: [{ id: 'd1', text: 'The output always has the same length and order.' }],
  evidenceSpans: [{ id: 'e1', text: 'Each element of the new array is a callback result.' }],
};
const requests = [{ id: 'r1', text: 'Explain the callback result.', active: true }];
const input = () => ({ kind: 'final', blocks: [], assessment: {
  claims: [{ draftSpanId: 'd1', evidenceSpanId: 'e1', support: 'broader_than_evidence', publication: null,
    basis: { assertedSpanId: 'd1', note: 'PRIVATE_REVIEWER_NOTE must never be copied.' } }],
  requests: [{ requestSpanId: 'r1', status: 'unresolved', draftSpanIds: [], basis: 'PRIVATE_REQUEST_NOTE' }],
} });

describe('Bounded execution-local web audit feedback', () => {
  it('projects exact server text and validated verdicts without private notes or stale handles', () => {
    const value = input();
    const before = JSON.stringify(value);
    const result = inspectWebAuditAssessment(value, spans, requests);

    assert.equal(result.decision, 'needsRevision');
    assert.deepEqual(result.revisionContext, { items: [
        { kind: 'claim', text: spans.draftSpans[0].text, support: 'broader_than_evidence', truncated: false },
        { kind: 'request', text: requests[0].text, issue: 'unresolved', truncated: false },
      ], omittedCount: 0 });
    assert(!JSON.stringify(result.revisionContext).includes('PRIVATE_'));
    assert(!JSON.stringify(result.revisionContext).includes('SpanId'));
    assert.equal(JSON.stringify(value), before);
  });

  it('checks all later identities and declared witnesses before exposing any known earlier gap', () => {
    for (const invalid of [{ ...input().assessment.claims[0], draftSpanId: 'forged' },
    { ...input().assessment.claims[0], evidenceSpanId: 'forged' },
    { ...input().assessment.claims[0], basis: { assertedSpanId: 'forged', note: 'Invalid identity.' } }]) {
      assert.throws(() => inspectWebAuditAssessment({ ...input(), assessment: {
          ...input().assessment, claims: [invalid],
        } }, spans, requests), { code: 'web_citation_unverified' });
    }
  });

  it('identifies missing assessments and discarded answer selections without trusting a positive request note', () => {
    const value = input();
    const missing = inspectWebAuditAssessment({ ...value, assessment: { ...value.assessment, requests: [] } }, spans, requests);

    assert.equal(missing.revisionContext.items.at(-1)?.kind, 'request');
    assert(JSON.stringify(missing.revisionContext).includes('missing_assessment'));

    const discarded = inspectWebAuditAssessment({ ...value, assessment: { ...value.assessment,
        requests: [{ ...value.assessment.requests[0], status: 'addressed', draftSpanIds: ['d1'] }],
      } }, spans, requests);

    assert(JSON.stringify(discarded.revisionContext).includes('discarded_answer'));
  });

  it('retains prior negative feedback across unrelated repairs and deduplicates newer judgments by immutable text', () => {
    const old = inspectWebAuditAssessment(input(), spans, requests).revisionContext;

    assert.deepEqual(mergeWebAuditRevisionContext(old, { items: [], omittedCount: 0 }), old);

    const next: WebAuditRevisionContext = { items: [{ kind: 'claim', text: spans.draftSpans[0].text,
        support: 'not_shown', truncated: false }], omittedCount: 0 };
    const combined = mergeWebAuditRevisionContext(old, next);

    assert.equal(combined.items.length, 2);
    assert.equal(combined.items[0].kind === 'claim' && combined.items[0].support, 'not_shown');
    assert(Object.isFrozen(combined) && Object.isFrozen(combined.items) && Object.isFrozen(combined.items[0]));
  });

  it('bounds the escaped transport as well as item count and marks clipped Unicode without splitting characters', () => {
    const items = Array.from({ length: 30 }, (_, index) => ({ kind: 'claim' as const,
      text: `${index}:` + '\u0001🌍'.repeat(500), support: 'not_shown' as const, truncated: false }));
    const result = mergeWebAuditRevisionContext(undefined, { items, omittedCount: 2 });

    assert(result.items.length <= 8);
    assert(Buffer.byteLength(JSON.stringify(JSON.stringify({ items: result.items })), 'utf8') <= 4000);
    assert(result.omittedCount > 2);
    assert(result.items.every(item => item.truncated && !/[\uD800-\uDBFF]$/u.test(item.text)));
  });

  it('prioritizes validated publication-request gaps before unrelated negative claims within the unchanged context bound', () => {
    const drafts = Array.from({ length: 10 }, (_, index) => ({ id: `d${index + 1}`, text: `Unsupported addition ${index}.` }));
    const objective = [{ id: 'r1', text: 'Verify the article publication date.', active: true }];
    const value = { kind: 'final', blocks: [], assessment: {
        claims: drafts.map(draft => ({ draftSpanId: draft.id, evidenceSpanId: null, support: 'not_shown', publication: null,
          basis: { assertedSpanId: draft.id, note: 'PRIVATE_NOTE must not be copied.' } })),
        requests: [{ requestSpanId: 'r1', status: 'constraint_satisfied', draftSpanIds: [], basis: 'PRIVATE_REQUEST_NOTE' }],
      } };
    const result = inspectWebAuditAssessment(value, { draftSpans: drafts, evidenceSpans: [],
      requestEvidenceRequirements: [{ ...objective[0], role: 'article_publication' }] }, objective);

    assert.equal(result.decision, 'publication_unverified');
    assert.deepEqual(result.revisionContext.items[0], { kind: 'request', text: objective[0].text,
      issue: 'publication_unverified', truncated: false });
    assert.equal(result.revisionContext.items.length, 8);
    assert.equal(result.revisionContext.omittedCount, 3);
    assert(Buffer.byteLength(JSON.stringify(JSON.stringify({ items: result.revisionContext.items })), 'utf8') <= 4000);
    assert(!JSON.stringify(result.revisionContext).includes('PRIVATE_'));
  });
});
