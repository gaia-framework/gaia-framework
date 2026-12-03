import assert from 'node:assert/strict';
import { parseWebRequestEvidenceDecision, validateWebRequestEvidenceRequirements } from './WebRequestEvidencePolicy.js';
import { validateWebAuditAssessment } from '../review/audit/WebAuditAssessmentPolicy.js';

const requests = [{ id: 'r1', text: 'Verify original article publication.', active: true },
  { id: 'r2', text: 'Explain the reported event.', active: true }];
const decision = { kind: 'final', answer: 'An article summary.', citations: [{ sourceRef: 'page' }],
  requestEvidence: { r1: 'article_publication', r2: 'other' } };
const fails = (run: () => unknown) => assert.throws(run, { code: 'web_citation_unverified' });

describe('Pinned request evidence obligations', () => {
  it('strips only the exact complete role map and binds frozen copies of the server request identities', () => {
    const mutable = structuredClone(requests);
    const parsed = parseWebRequestEvidenceDecision(JSON.stringify(decision), mutable);
    const { requestEvidence: _roles, ...expected } = decision;

    assert.deepEqual(JSON.parse(parsed.text), expected);
    assert.deepEqual(parsed.requirements, requests.map((span, index) => ({ ...span, role: index ? 'other' : 'article_publication' })));
    assert(Object.isFrozen(parsed.requirements));
    assert(parsed.requirements.every(Object.isFrozen));
    mutable[0].text = 'Changed external text.';

    assert.equal(parsed.requirements[0].text, requests[0].text);
    assert.notEqual(parsed.requirements[0], mutable[0]);
    assert.equal(validateWebRequestEvidenceRequirements(parsed.requirements, requests), parsed.requirements);
  });

  it('pins publication roles across repeated formulations while permitting stronger subsequent requirements', () => {
    const first = parseWebRequestEvidenceDecision(JSON.stringify(decision), requests);
    const next = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision, kind: 'continue',
      requestEvidence: { r1: 'other', r2: 'article_publication' } }), requests, first.requirements);

    assert.deepEqual(next.requirements.map(span => span.role), ['article_publication', 'article_publication']);
    assert.deepEqual(first.requirements.map(span => span.role), ['article_publication', 'other']);

    const fresh = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision, requestEvidence: { r1: 'other', r2: 'other' } }), requests);

    assert.deepEqual(fresh.requirements.map(span => span.role), ['other', 'other']);
  });

  it('binds CC navigation and attribution interpretations to exact requests without classifying compound objectives', () => {
    const spans = [
      { id: 'r4', text: 'Beginne mit https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/flatMap. ', active: true },
      { id: 'r9', text: 'Zitiere die genaue tatsächlich gelesene Methodenseite.', active: true },
      { id: 'r6', text: 'Öffne ein deutsches Ergebnis, erkläre map anhand dieser Seite und zitiere ihre genaue URL.', active: true },
    ];
    const requestEvidence = { r4: 'research_navigation', r9: 'source_attribution', r6: 'other' };
    const parsed = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision, requestEvidence }), spans);

    assert.deepEqual(parsed.requirements, spans.map(span => ({ ...span, role: requestEvidence[span.id as keyof typeof requestEvidence] })));
    assert.equal(parsed.requirements[2].role, 'other');
    assert(parsed.requirements.every(Object.isFrozen));
    assert.deepEqual(Object.keys(JSON.parse(parsed.text)), ['kind', 'answer', 'citations']);

    for (const changed of [{ ...spans[0], text: spans[0].text.trim() }, { ...spans[0], active: false }]) {
      fails(() => validateWebRequestEvidenceRequirements(parsed.requirements, [changed, ...spans.slice(1)]));
    }
  });

  it('pins the first advisory interpretation but lets publication obligations take precedence', () => {
    const first = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision,
      requestEvidence: { r1: 'research_navigation', r2: 'source_attribution' } }), requests);
    const second = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision,
      requestEvidence: { r1: 'source_attribution', r2: 'other' } }), requests, first.requirements);

    assert.deepEqual(second.requirements.map(span => span.role), ['research_navigation', 'source_attribution']);

    const upgraded = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision,
      requestEvidence: { r1: 'article_publication', r2: 'article_publication' } }), requests, second.requirements);
    const retained = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision,
      requestEvidence: { r1: 'research_navigation', r2: 'source_attribution' } }), requests, upgraded.requirements);

    assert.deepEqual(retained.requirements.map(span => span.role), ['article_publication', 'article_publication']);

    const initiallyOther = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision,
      requestEvidence: { r1: 'other', r2: 'other' } }), requests);
    const later = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision,
      requestEvidence: { r1: 'research_navigation', r2: 'source_attribution' } }), requests, initiallyOther.requirements);

    assert.deepEqual(later.requirements, first.requirements);
  });

  it('never turns advisory roles into request completion, claim support or evidence authority', () => {
    const parsed = parseWebRequestEvidenceDecision(JSON.stringify({ ...decision,
      requestEvidence: { r1: 'research_navigation', r2: 'source_attribution' } }), requests);
    const spans = { draftSpans: [{ id: 'd1', text: 'A page-backed claim.' }], evidenceSpans: [{ id: 'e1', text: 'Actual shown passage.' }],
      requestEvidenceRequirements: parsed.requirements };
    const value = { kind: 'final', blocks: [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }], assessment: {
        claims: [{ draftSpanId: 'd1', evidenceSpanId: 'e1', support: 'supported', publication: null,
          basis: { assertedSpanId: 'd1', note: 'A fallible positive comparison.' } }],
        requests: requests.map(span => ({ requestSpanId: span.id, status: 'unresolved', draftSpanIds: [], basis: 'The objective is still missing.' })),
      } };

    assert.equal(validateWebAuditAssessment(value, spans, requests), 'needsRevision');

    const constraints = { ...value, assessment: { ...value.assessment,
        requests: requests.map(span => ({ requestSpanId: span.id, status: 'constraint_satisfied', draftSpanIds: [], basis: 'A recorded procedural step.' })),
        claims: [{ ...value.assessment.claims[0], support: 'broader_than_evidence' }],
      } };

    assert.equal(validateWebAuditAssessment(constraints, spans, requests), 'needsRevision');
    fails(() => validateWebAuditAssessment({ ...constraints, blocks: [{ draftSpanId: 'd1', evidenceSpanId: 'invented' }] }, spans, requests));

    const publication = { ...spans, requestEvidenceRequirements: parsed.requirements.map(span => ({ ...span, role: 'article_publication' as const })) };

    assert.equal(validateWebAuditAssessment({ ...value, assessment: { ...value.assessment, requests: constraints.assessment.requests } }, publication, requests),
      'publication_unverified');
  });

  it('rejects partial, extra, coerced or duplicate role maps instead of silently filling obligations', () => {
    for (const requestEvidence of [undefined, null, [], { r1: 'article_publication' }, { r1: 'other', r2: 'other', r3: 'other' },
      { r1: ['article_publication'], r2: 'other' }, { r1: 'publication', r2: 'other' }, { r1: true, r2: 'other' }]) {
      fails(() => parseWebRequestEvidenceDecision(JSON.stringify({ ...decision, requestEvidence }), requests));
    }

    fails(() => parseWebRequestEvidenceDecision('{"kind":"final","requestEvidence":{"r1":"other","r1":"article_publication","r2":"other"}}', requests));
    fails(() => parseWebRequestEvidenceDecision('x'.repeat(48_001), requests));
  });

  it('rejects changed, reordered-identity, duplicate or forged pinned inventories without cross-task carry', () => {
    const first = parseWebRequestEvidenceDecision(JSON.stringify(decision), requests);

    for (const changed of [[{ ...requests[0], text: 'A different task.' }, requests[1]],
    [{ ...requests[0], active: false }, requests[1]], [{ ...requests[0], id: 'r3' }, requests[1]]]) {
      fails(() => parseWebRequestEvidenceDecision(JSON.stringify(decision), changed, first.requirements));
    }

    for (const pinned of [first.requirements.slice(0, 1), [first.requirements[0], first.requirements[0]],
    [{ ...first.requirements[0], role: 'unknown' }, first.requirements[1]],
    [{ ...first.requirements[0], extra: true }, first.requirements[1]]]) {
      fails(() => validateWebRequestEvidenceRequirements(pinned as typeof first.requirements, requests));
    }

    fails(() => parseWebRequestEvidenceDecision(JSON.stringify(decision), [requests[0], requests[0]]));
    fails(() => parseWebRequestEvidenceDecision(JSON.stringify(decision), Array.from({ length: 201 }, (_, index) => ({ ...requests[0], id: `r${index}` }))));
  });

  it('keeps empty request inventories explicit and leaves downstream envelope validation intact', () => {
    const parsed = parseWebRequestEvidenceDecision(JSON.stringify({ kind: 'final', forged: true, requestEvidence: {} }), []);

    assert.deepEqual(JSON.parse(parsed.text), { kind: 'final', forged: true });
    assert.deepEqual(parsed.requirements, []);
    fails(() => parseWebRequestEvidenceDecision(JSON.stringify({ kind: 'final', requestEvidence: { r1: 'other' } }), []));
  });

  it('accepts the full bounded inventory without adding claims, evidence or tool authority', () => {
    const spans = Array.from({ length: 200 }, (_, index) => ({ id: `r${index}`, text: `Requested item ${index}.`, active: true }));
    const requestEvidence = Object.fromEntries(spans.map(span => [span.id, 'other']));
    const parsed = parseWebRequestEvidenceDecision(JSON.stringify({ kind: 'continue',
      plan: { kind: 'open', sourceRef: 'untrusted-handle-for-later-validation' }, requestEvidence }), spans);

    assert.equal(parsed.requirements.length, 200);
    assert.deepEqual(JSON.parse(parsed.text), { kind: 'continue', plan: { kind: 'open', sourceRef: 'untrusted-handle-for-later-validation' } });
    assert(parsed.requirements.every(requirement => !('evidenceSpanId' in requirement)));
  });
});
