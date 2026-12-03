import assert from 'node:assert/strict';
import { inspectWebAuditAssessment, validateWebAuditAssessment, webAuditRequestSpans, type WebAuditAssessmentSpans } from './WebAuditAssessmentPolicy.js';
import { parseWebFinalCandidatePruning } from '../candidate/WebFinalCandidateReviewPolicy.js';
import { unwrapWebReviewOutput } from '../WebReviewOutputSchema.js';

const spans = {
  draftSpans: [{ id: 'd1', text: 'The page was published on 22 October.' }, { id: 'd2', text: 'Its event date is unverified.' }],
  evidenceSpans: [{ id: 'e1', text: 'Published: 22 October' }, { id: 'e2', text: 'The study tested cells in vitro.' }],
};
const requests = webAuditRequestSpans([], 'Verify publication. Distinguish event timing.');
const block = { draftSpanId: 'd1', evidenceSpanId: 'e1' };
const claim = { draftSpanId: 'd1', evidenceSpanId: 'e1', publication: null, support: 'supported',
  basis: { asserted: 'The original publication date is October 22.', shown: 'The header states the original publication date.' } };
const secondClaim = { draftSpanId: 'd2', evidenceSpanId: 'e2', publication: null, support: 'supported',
  basis: { asserted: 'Event timing remains unverified.', shown: 'The shown article does not give event timing.' } };
const request = { requestSpanId: 'r1', status: 'addressed', draftSpanIds: ['d1'], basis: 'The selected sentence supplies the date.' };
const unresolved = { requestSpanId: 'r2', status: 'unresolved', draftSpanIds: [], basis: 'The draft omits event timing.' };
const envelope = () => ({ kind: 'final', blocks: [block], assessment: { claims: [claim, secondClaim], requests: [request, unresolved] } });
const validate = (value: unknown) => validateWebAuditAssessment(value, spans, requests);
const fails = (value: unknown) => assert.throws(() => validate(value), { code: 'web_citation_unverified' });

describe('Pinned original-publication request obligations', () => {
  const objective = [{ id: 'r1', text: 'Verify original publication from the opened page.', active: true }];
  const source = { sourceRef: 'npr-page', url: 'https://example.org/2026/10/23/article', observedKind: 'extracted_page' as const };
  const view = { draftSpans: [{ id: 'd1', text: 'NPR published this article on October 23, 2026.' }],
    evidenceSpans: [{ id: 'e1', ...source, text: '# Technology news\nBy Reporter\nThe photo was taken on October 22, 2026.' }],
    requestEvidenceRequirements: [{ ...objective[0], role: 'article_publication' as const }] };
  const input = () => ({ kind: 'final', blocks: [block], assessment: {
    claims: [{ ...claim, publication: null, basis: { assertedSpanId: 'd1', note: 'The URL suggests today.' } }],
    requests: [{ ...request, basis: 'Publication verified.' }],
  } });
  const check = (value: unknown, data: WebAuditAssessmentSpans = view) => validateWebAuditAssessment(value, data, objective);

  it('reports the exact CJ addressed publication-request gaps even when every selected limitation has a known witness', () => {
    const units = [
      { id: 'r5', text: 'Find one science or technology news article published today.', active: true },
      { id: 'r7', text: 'Open a result and verify its publication date in the page.', active: true },
      { id: 'r8', text: 'Read the publication date and supporting article passage before answering.', active: true },
      { id: 'r9', text: 'Distinguish publication date from event date.', active: true },
      { id: 'r10', text: 'If today cannot be verified, clearly say so.', active: true },
    ];
    const limited = { ...view, draftSpans: [{ id: 'd1', text: 'The original publication date remains unverified from this passage.' }],
      requestEvidenceRequirements: units.map(unit => ({ ...unit, role: unit.id === 'r5' ? 'other' as const : 'article_publication' as const })) };
    const value = { ...input(), kind: 'limitation', stop: { reason: 'scope_or_limit', detail: 'No date was verified in the shown passage.' },
      assessment: { claims: input().assessment.claims, requests: units.map(unit => ({ requestSpanId: unit.id,
          status: unit.id === 'r5' ? 'limited' : 'addressed', draftSpanIds: ['d1'], basis: 'PRIVATE_NOTE: obligation satisfied.' })) } };
    const before = structuredClone({ value, limited });
    const result = inspectWebAuditAssessment(value, limited, units);

    assert.equal(result.decision, 'publication_unverified');
    assert.deepEqual(result.revisionContext, { items: units.slice(1).map(unit => ({ kind: 'request', text: unit.text,
        issue: 'publication_unverified', truncated: false })), omittedCount: 0 });
    assert(!JSON.stringify(result.revisionContext).includes('PRIVATE_NOTE'));
    assert(!JSON.stringify(result.revisionContext).includes('SpanId'));
    assert.deepEqual({ value, limited }, before);

    const corrected = { ...value, assessment: { ...value.assessment,
        requests: value.assessment.requests.map(row => ({ ...row, status: 'limited' })) } };
    const accepted = inspectWebAuditAssessment(corrected, limited, units);

    assert.equal(accepted.decision, 'accepted');
    assert.deepEqual(accepted.revisionContext, { items: [], omittedCount: 0 });

    const extra = [...units, { id: 'r11', text: 'Another exact objective.', active: true }];
    const extended = { ...limited, requestEvidenceRequirements: [...limited.requestEvidenceRequirements, { ...extra.at(-1)!, role: 'other' as const }] };

    assert.throws(() => inspectWebAuditAssessment({ ...value, assessment: { ...value.assessment,
        requests: [...value.assessment.requests, { requestSpanId: 'forged', status: 'unresolved', draftSpanIds: [], basis: 'No evidence.' }] } }, extended, extra),
      { code: 'web_citation_unverified' });
  });

  it('exposes a publication constraint-satisfied gap without adding feedback to unrelated or genuinely witnessed requests', () => {
    const value = input();
    const constrained = { ...value, assessment: { ...value.assessment,
        requests: [{ ...value.assessment.requests[0], status: 'constraint_satisfied', draftSpanIds: [] }] } };

    assert.deepEqual(inspectWebAuditAssessment(constrained, view, objective).revisionContext, { items: [
        { kind: 'request', text: objective[0].text, issue: 'publication_unverified', truncated: false },
      ], omittedCount: 0 });

    const other = { ...view, requestEvidenceRequirements: [{ ...objective[0], role: 'other' as const }] };

    assert.deepEqual(inspectWebAuditAssessment(constrained, other, objective).revisionContext, { items: [], omittedCount: 0 });

    const dated = { ...view, evidenceSpans: [{ ...view.evidenceSpans[0], text: 'Published October 23, 2026' }] };
    const supported = { ...value, assessment: { ...value.assessment, claims: [{ ...value.assessment.claims[0],
          publication: { role: 'original_publication', evidenceSpanId: 'e1', value: 'October 23, 2026' } }] } };
    const accepted = inspectWebAuditAssessment(supported, dated, objective);

    assert.equal(accepted.decision, 'accepted');
    assert.deepEqual(accepted.revisionContext, { items: [], omittedCount: 0 });
  });

  it('rejects the retained BR publication:null bypass even when the audit claims the date objective is addressed', () => {
    const value = input();
    const before = JSON.stringify(value);

    assert.equal(check(value), 'publication_unverified');
    assert.equal(JSON.stringify(value), before);
    assert.equal(check({ ...value, assessment: { ...value.assessment,
        requests: [{ ...value.assessment.requests[0], status: 'constraint_satisfied', draftSpanIds: [] }] } }), 'publication_unverified');
  });

  it('accepts an actual literal publication witness and leaves unrelated or snippet-only objectives unaffected', () => {
    const dated = { ...view, evidenceSpans: [{ ...view.evidenceSpans[0], text: 'Published October 23, 2026' }] };
    const value = input();
    const supported = { ...value, assessment: { ...value.assessment, claims: [{ ...value.assessment.claims[0],
          publication: { role: 'original_publication', evidenceSpanId: 'e1', value: 'October 23, 2026' } }] } };

    assert.equal(check(supported, dated), 'accepted');
    assert.equal(check(value, { ...view, requestEvidenceRequirements: [{ ...objective[0], role: 'other' }] }), 'accepted');
    assert.equal(validateWebAuditAssessment(value, { draftSpans: view.draftSpans, evidenceSpans: view.evidenceSpans }, objective), 'accepted');
  });

  it('permits an explicit selected limitation and an inactive superseded objective without inventing a publication witness', () => {
    const limited = { ...view, draftSpans: [{ id: 'd1', text: 'The original publication date remains unverified from this passage.' }] };
    const value = input();
    const answer = { ...value, kind: 'limitation', stop: { reason: 'no_useful_path', detail: 'No useful permitted source remains.' },
      assessment: { ...value.assessment, requests: [{ ...value.assessment.requests[0], status: 'limited' }] } };

    assert.equal(check(answer, limited), 'accepted');
    assert.equal(check({ ...value, assessment: answer.assessment }, limited), 'needsRevision');
    assert.equal(check({ ...value, assessment: { ...value.assessment,
        requests: [{ ...value.assessment.requests[0], status: 'unresolved', draftSpanIds: [] }] } }), 'needsRevision');

    const inactive = [{ ...objective[0], active: false }];
    const inactiveView = { ...view, requestEvidenceRequirements: [{ ...inactive[0], role: 'article_publication' as const }] };

    assert.equal(validateWebAuditAssessment({ ...value, assessment: { ...value.assessment,
        requests: [{ ...value.assessment.requests[0], status: 'superseded', draftSpanIds: [] }] } }, inactiveView, inactive), 'accepted');
  });

  it('still validates all later forged identities and declared witnesses before returning a known objective gap', () => {
    const value = input();
    const extended = { ...view, draftSpans: [...view.draftSpans, { id: 'd2', text: 'Another point.' }] };

    for (const later of [{ ...value.assessment.claims[0], draftSpanId: 'unknown' },
    { ...value.assessment.claims[0], draftSpanId: 'd2', evidenceSpanId: 'unknown' },
    { ...value.assessment.claims[0], draftSpanId: 'd2', publication: { role: 'original_publication', evidenceSpanId: 'unknown', value: 'October 23' } }]) {
      assert.throws(() => check({ ...value, assessment: { ...value.assessment,
          claims: [...value.assessment.claims, later] } }, extended), { code: 'web_citation_unverified' });
    }

    assert.throws(() => check({ ...value, assessment: { ...value.assessment, requests: [{ ...request, requestSpanId: 'unknown' }] } }),
      { code: 'web_citation_unverified' });
  });

  it('requires the objective to reference the retained publication witness, not an unrelated selected date claim', () => {
    const value = input();
    const dated = { ...view, draftSpans: [...view.draftSpans, { id: 'd2', text: 'A different article was published October 22.' }],
      evidenceSpans: [...view.evidenceSpans, { id: 'e2', ...source, sourceRef: 'different-page', url: 'https://example.org/other', text: 'Published October 22' }] };
    const other = { ...value.assessment.claims[0], draftSpanId: 'd2', evidenceSpanId: 'e2',
      publication: { role: 'original_publication', evidenceSpanId: 'e2', value: 'October 22' },
      basis: { assertedSpanId: 'd2', note: 'The other article has a date header.' } };

    assert.equal(check({ ...value, blocks: [...value.blocks, { draftSpanId: 'd2', evidenceSpanId: 'e2' }],
      assessment: { ...value.assessment, claims: [...value.assessment.claims, other] } }, dated), 'publication_unverified');

    const borrowed = { ...value, assessment: { ...value.assessment, claims: [{ ...value.assessment.claims[0],
          publication: { role: 'original_publication', evidenceSpanId: 'e2', value: 'October 22' } }] } };

    assert.throws(() => check(borrowed, dated), { code: 'web_citation_unverified' });
  });

  it('validates pinned identities and does not turn dropped negative or unresolved objectives into publication assertions', () => {
    const value = input();

    for (const requirement of [{ ...view.requestEvidenceRequirements[0], text: 'Different request.' },
    { ...view.requestEvidenceRequirements[0], role: 'unknown' }, { ...view.requestEvidenceRequirements[0], active: false }]) {
      assert.throws(() => check(value, { ...view, requestEvidenceRequirements: [requirement] } as WebAuditAssessmentSpans),
        { code: 'web_citation_unverified' });
    }

    const dropped = { ...view, draftSpans: [...view.draftSpans, { id: 'd2', text: 'Unsupported publication claim.' }] };
    const negative = { ...value.assessment.claims[0], draftSpanId: 'd2', support: 'not_shown', evidenceSpanId: null,
      basis: { assertedSpanId: 'd2', note: 'No shown original publication date.' } };

    assert.equal(check({ ...value, assessment: { claims: [...value.assessment.claims, negative],
        requests: [{ ...value.assessment.requests[0], status: 'unresolved', draftSpanIds: [] }] } }, dropped), 'needsRevision');
  });
});

describe('Server-referenced private comparison notes', () => {
  const inventory = { draftSpans: [spans.draftSpans[0]], evidenceSpans: [spans.evidenceSpans[0]] };
  const objective = [requests[0]];
  const value = (basis: unknown) => ({ kind: 'final', blocks: [block], assessment: {
    claims: [{ ...claim, basis }], requests: [request],
  } });
  const check = (basis: unknown) => validateWebAuditAssessment(value(basis), inventory, objective);

  it('accepts a bounded nonliteral comparison note bound to the unchanged original claim and evidence IDs', () => {
    for (const note of ['The complete date assertion follows from the page header, without adding event timing.', 'x'.repeat(1024)]) {
      const basis = { assertedSpanId: 'd1', note };

      assert(!inventory.evidenceSpans[0].text.includes(note));

      const snapshot = JSON.stringify(value(basis));

      assert.equal(check(basis), 'accepted');
      assert.equal(JSON.stringify(value(basis)), snapshot);
    }
  });

  it('rejects unknown or coerced claim IDs, missing/blank/oversized notes and undeclared fields', () => {
    for (const basis of [{ assertedSpanId: 'unknown', note: 'Comparison.' }, { assertedSpanId: ['d1'], note: 'Comparison.' },
    { assertedSpanId: 'd1', note: '' }, { assertedSpanId: 'd1', note: ' ' }, { assertedSpanId: 'd1', note: 'x'.repeat(1025) },
    { assertedSpanId: 'd1', note: ['Comparison.'] }, { assertedSpanId: 'd1' }, { assertedSpanId: 'd1', note: 'Comparison.', extra: true }]) {
      assert.throws(() => check(basis), { code: 'web_citation_unverified' });
    }

    assert.throws(() => validateWebAuditAssessment({ ...value({ assertedSpanId: 'd1', note: 'Comparison.' }), assessment: {
        claims: [{ ...claim, evidenceSpanId: 'unknown', basis: { assertedSpanId: 'd1', note: 'Comparison.' } }], requests: [request],
      } }, inventory, objective), { code: 'web_citation_unverified' });
  });
});

describe('AY retained known claim with no selected evidence witness', () => {
  const inventory = { draftSpans: [{ id: 'd1', text: 'The method creates a new array.' },
    { id: 'd7', text: '[developer.mozilla.org](<https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/map>)' }],
  evidenceSpans: [{ id: 'e1', text: 'Die Methode erstellt ein neues Array.' }] };
  const objectives = [{ id: 'r1', text: 'Erkläre die Methode und zitiere die Quelle.', active: true }];
  const input = () => ({ kind: 'final', blocks: [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }, { draftSpanId: 'd7', evidenceSpanId: null }],
    assessment: { claims: [{ draftSpanId: 'd1', evidenceSpanId: 'e1', publication: null, support: 'supported', basis: { assertedSpanId: 'd1', note: 'The behavior is shown.' } },
      { draftSpanId: 'd7', evidenceSpanId: null, publication: null, support: 'supported', basis: { assertedSpanId: 'd7', note: 'The canonical citation names the source.' } }],
    requests: [{ requestSpanId: 'r1', status: 'addressed', draftSpanIds: ['d1', 'd7'], basis: 'The method and citation are selected.' }] } });
  const check = (value: unknown) => validateWebAuditAssessment(value, inventory, objectives);

  it('requires revision without inferring a witness, dropping a span or changing the selected support verdict', () => {
    const value = input();
    const before = JSON.stringify(value);

    assert.equal(check(value), 'needsRevision');
    assert.equal(JSON.stringify(value), before);
  });

  it('validates later forged identities, duplicate rows, malformed notes and witness mismatches despite the known null gap', () => {
    const value = input();

    for (const row of [{ ...value.assessment.claims[1], draftSpanId: 'unknown' },
    { ...value.assessment.claims[1], evidenceSpanId: 'unknown' },
    { ...value.assessment.claims[1], evidenceSpanId: 'e1' },
    { ...value.assessment.claims[1], basis: { assertedSpanId: 'd1', note: 'Wrong identity.' } }]) {
      assert.throws(() => check({ ...value, assessment: { ...value.assessment, claims: [value.assessment.claims[0], row] } }),
        { code: 'web_citation_unverified' });
    }

    for (const later of [{ ...value.assessment.requests[0], requestSpanId: 'unknown' },
    { ...value.assessment.requests[0], draftSpanIds: ['unknown'] }, value.assessment.requests[0]]) {
      assert.throws(() => validateWebAuditAssessment({ ...value, assessment: { ...value.assessment,
          requests: [...value.assessment.requests, later] } }, inventory, [...objectives, { id: 'r2', text: 'Other objective.', active: true }]),
        { code: 'web_citation_unverified' });
    }

    const extended = { ...inventory, draftSpans: [...inventory.draftSpans, { id: 'd8', text: 'Another actual draft.' }] };

    for (const later of [{ ...value.assessment.claims[0], draftSpanId: 'unknown' }, value.assessment.claims[1],
    { ...value.assessment.claims[0], draftSpanId: 'd8', evidenceSpanId: 'unknown' },
    { ...value.assessment.claims[0], draftSpanId: 'd8', publication: null, support: 'unknown' }]) {
      assert.throws(() => validateWebAuditAssessment({ ...value, assessment: { ...value.assessment,
          claims: [...value.assessment.claims, later] } }, extended, objectives), { code: 'web_citation_unverified' });
    }
  });
});

describe('Selected CJ not-shown claim with a missing witness', () => {
  const source = { sourceRef: 'cj-page', url: 'https://example.org/news', observedKind: 'extracted_page' as const };
  const content = 'By Reporter\nThe researchers tested a new technique.';
  const inventory = { draftSpans: [{ id: 'd1', text: 'I cannot verify that this article was published today.' }],
    evidenceSpans: [{ id: 'e1', text: content, ...source }] };
  const objectives = [{ id: 'r1', text: 'Verify the publication date.', active: true }];
  const context = { evidence: [{ ...source, content }], managedUrls: [source.url], unobservedUrls: [], searches: [], sources: [] };
  const proof = { ...inventory, requestSpans: objectives, synthesisDisposition: 'limitation' as const };
  const input = () => ({ kind: 'limitation', blocks: [{ draftSpanId: 'd1', evidenceSpanId: null }],
    stop: { reason: 'scope_or_limit', detail: 'No publication date was verified in the supplied passage.' }, assessment: {
      claims: [{ draftSpanId: 'd1', evidenceSpanId: null, support: 'not_shown', publication: null,
        basis: { assertedSpanId: 'd1', note: 'The requested publication metadata is not shown.' } }],
      requests: [{ requestSpanId: 'r1', status: 'limited', draftSpanIds: ['d1'], basis: 'The limitation is explicit.' }],
    } });

  it('returns only bounded revision for a known selected not-shown/null row without changing its verdict or choosing evidence', () => {
    const value = input();
    const before = structuredClone(value);
    const result = inspectWebAuditAssessment(value, inventory, objectives);

    assert.equal(result.decision, 'needsRevision');
    assert.deepEqual(result.revisionContext.items[0], { kind: 'claim', text: inventory.draftSpans[0].text,
      support: 'not_shown', truncated: false });

    const revision = parseWebFinalCandidatePruning(JSON.stringify(value), context, proof, true, () => true);

    assert.equal(revision.kind, 'continue');
    assert(!Object.hasOwn(revision, 'text'));
    assert.deepEqual(value, before);

    for (const [allowed, permitted] of [[false, true], [true, false]]) {
      assert.throws(() => parseWebFinalCandidatePruning(JSON.stringify(value), context, proof, allowed, () => permitted),
        { code: 'web_citation_unverified' });
    }
  });

  it('keeps selected broader/contradicted null rows and malformed or forged comparisons fail-closed', () => {
    const value = input();
    const original = value.assessment.claims[0];

    for (const changed of [
      { ...original, support: 'broader_than_evidence' }, { ...original, support: 'contradicted' },
      { ...original, draftSpanId: 'unknown' }, { ...original, evidenceSpanId: 'unknown' },
      { ...original, basis: { assertedSpanId: 'forged', note: 'Wrong identity.' } },
      { ...original, basis: { assertedSpanId: 'd1', note: '' } },
      { ...original, publication: { role: 'original_publication', evidenceSpanId: 'unknown', value: 'October 23' } },
    ]) assert.throws(() => inspectWebAuditAssessment({ ...value, assessment: { ...value.assessment, claims: [changed] } }, inventory, objectives),
      { code: 'web_citation_unverified' });
  });

  it('validates every later row before returning the known negative/null revision', () => {
    const value = input();
    const extended = { ...inventory, draftSpans: [...inventory.draftSpans, { id: 'd2', text: 'Another point.' }] };
    const later = { draftSpanId: 'd2', evidenceSpanId: 'e1', support: 'supported', publication: null,
      basis: { assertedSpanId: 'd2', note: 'The source states this point.' } };

    for (const changed of [{ ...later, draftSpanId: 'unknown' }, { ...later, evidenceSpanId: 'unknown' },
    { ...later, basis: { assertedSpanId: 'd2', note: '' } }, value.assessment.claims[0]]) {
      assert.throws(() => inspectWebAuditAssessment({ ...value, assessment: { ...value.assessment,
          claims: [...value.assessment.claims, changed] } }, extended, objectives), { code: 'web_citation_unverified' });
    }

    assert.throws(() => inspectWebAuditAssessment({ ...value, assessment: { ...value.assessment,
        requests: [...value.assessment.requests, { requestSpanId: 'unknown', status: 'unresolved', draftSpanIds: [], basis: 'Missing.' }] } },
      inventory, [...objectives, { id: 'r2', text: 'Another objective.', active: true }]), { code: 'web_citation_unverified' });
  });
});

describe('Discarded AU negative comparison with no source witness', () => {
  const url = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
  const content = 'Die **`map()`** Methode von [`Array`](/de/docs/Web/JavaScript/Reference/Global_Objects/Array) Instanzen erstellt ein neues Array, das mit den Ergebnissen einer bereitgestellten Funktion gefüllt ist, die auf jedes Element im aufrufenden Array angewendet wird.\n\n';
  const retained = 'Die `map()` Methode erstellt ein neues Array, indem sie eine bereitgestellte Funktion auf jedes Element des ursprünglichen Arrays anwendet. ';
  const discarded = 'Das resultierende Array hat dieselbe Länge wie das ursprüngliche Array – es enthält genau einen Wert pro Element, nämlich das Ergebnis der Callback-Funktion für dieses Element. ';
  const inventory = { draftSpans: [{ id: 'd1', text: retained }, { id: 'd6', text: discarded }],
    evidenceSpans: [{ id: 'e15', text: content, url, sourceRef: 'au-page' }] };
  const objectives = [{ id: 'r1', text: 'Erkläre map().', active: true }];
  const context = { evidence: [{ sourceRef: 'au-page', url, content, observedKind: 'extracted_page' as const }],
    managedUrls: [url], unobservedUrls: [], searches: [], sources: [] };
  const proof = { ...inventory, requestSpans: objectives, synthesisDisposition: 'final' as const };
  const input = () => ({ kind: 'final', blocks: [{ draftSpanId: 'd1', evidenceSpanId: 'e15' }], assessment: {
    claims: [
      { draftSpanId: 'd1', evidenceSpanId: 'e15', publication: null, support: 'supported', basis: { assertedSpanId: 'd1',
        shownQuote: 'erstellt ein neues Array, das mit den Ergebnissen einer bereitgestellten Funktion gefüllt ist, die auf jedes Element im aufrufenden Array angewendet wird', note: 'Paraphrased to focus on method behavior' } },
      { draftSpanId: 'd6', evidenceSpanId: null, publication: null, support: 'broader_than_evidence', basis: {
        assertedSpanId: 'd6', shownQuote: '', note: 'Array length preservation not explicitly stated' } },
    ], requests: [{ requestSpanId: 'r1', status: 'addressed', draftSpanIds: ['d1'], basis: 'The retained paragraph explains the method.' }],
  } });
  const check = (value: unknown) => validateWebAuditAssessment(value, inventory, objectives);
  const reject = (value: unknown) => assert.throws(() => check(value), { code: 'web_citation_unverified' });

  it('accepts a complete retained answer while discarding an unproven negative comparison without changing its verdict', () => {
    for (const support of ['broader_than_evidence', 'contradicted']) {
      const value = input();

      value.assessment.claims[1].support = support;

      const before = JSON.stringify(value);

      assert.equal(check(value), 'accepted');
      assert.equal(JSON.stringify(value), before);
    }
  });

  it('accepts a dropped negative/null referenced note without making that assertion publishable', () => {
    const value = input();
    const original = value.assessment.claims[1];
    const negative = { ...original, basis: { assertedSpanId: 'd6', note: original.basis.note } };
    const assessed = { ...value, assessment: { ...value.assessment, claims: [value.assessment.claims[0], negative] } };

    assert.equal(check(assessed), 'accepted');
    reject({ ...assessed, blocks: [...value.blocks, { draftSpanId: 'd6', evidenceSpanId: 'e15' }] });
    reject({ ...assessed, assessment: { ...assessed.assessment, claims: [value.assessment.claims[0], { ...negative, publication: null, support: 'supported' }] } });
  });

  it('keeps supported null, selected null, unknown evidence and malformed or legacy negative bases as hard failures', () => {
    const value = input();
    const negative = value.assessment.claims[1];

    for (const row of [{ ...negative, publication: null, support: 'supported' }, { ...negative, evidenceSpanId: 'unknown' },
    { ...negative, draftSpanId: 'unknown' }, { ...negative, basis: { ...negative.basis, assertedSpanId: 'd1' } },
    { ...negative, basis: { ...negative.basis, shownQuote: ' ' } }, { ...negative, basis: { ...negative.basis, shownQuote: 'invented' } },
    { ...negative, basis: { ...negative.basis, note: '' } }, { ...negative, basis: { ...negative.basis, note: 'x'.repeat(1025) } },
    { ...negative, basis: { ...negative.basis, extra: true } }, { ...negative, basis: { asserted: discarded, shown: 'No passage.' } }]) {
      reject({ ...value, assessment: { ...value.assessment, claims: [value.assessment.claims[0], row] } });
    }

    for (const evidenceSpanId of [null, 'e15']) reject({ ...value,
      blocks: [...value.blocks, { draftSpanId: 'd6', evidenceSpanId }] });
  });

  it('still validates later forged, duplicate and malformed claims or requests before returning a known-gap revision', () => {
    const value = input();
    const extended = { ...inventory, draftSpans: [...inventory.draftSpans, { id: 'd7', text: 'Another claim.' }] };

    for (const later of [{ ...value.assessment.claims[0], draftSpanId: 'unknown' },
    { ...value.assessment.claims[0], draftSpanId: 'd7', evidenceSpanId: 'unknown' }, value.assessment.claims[1],
    { ...value.assessment.claims[0], draftSpanId: 'd7', publication: null, support: 'unknown' }]) {
      assert.throws(() => validateWebAuditAssessment({ ...value, assessment: { ...value.assessment,
          claims: [...value.assessment.claims, later] } }, extended, objectives), { code: 'web_citation_unverified' });
    }

    for (const later of [{ ...value.assessment.requests[0], requestSpanId: 'unknown' },
    { ...value.assessment.requests[0], requestSpanId: 'r2', status: 'unknown' },
    { ...value.assessment.requests[0], requestSpanId: 'r2', draftSpanIds: ['unknown'] }]) {
      assert.throws(() => validateWebAuditAssessment({ ...value, assessment: { ...value.assessment,
          requests: [...value.assessment.requests, later] } }, inventory, [...objectives, { ...objectives[0], id: 'r2' }]),
        { code: 'web_citation_unverified' });
    }
  });

  it('does not use a discarded disposition to bypass publication or retained quotation validation', () => {
    const value = input();
    const [positive, negative] = value.assessment.claims;

    reject({ ...value, assessment: { ...value.assessment, claims: [positive, { ...negative,
          publication: { role: 'original_publication', evidenceSpanId: 'unknown', value: '23 October 2026' } }] } });

    assert.equal(check({ ...value, assessment: { ...value.assessment, claims: [{ ...positive,
          basis: { ...positive.basis, shownQuote: 'An invented retained quotation.' } }, negative] } }), 'needsRevision');

    const unresolved = { ...value, assessment: { ...value.assessment,
        requests: [{ ...value.assessment.requests[0], status: 'unresolved', draftSpanIds: [] }] } };

    assert.equal(check(unresolved), 'needsRevision');
  });

  it('renders only the supported selected span even with no tools or continuation allowance', () => {
    const value = input();
    const native = { kind: 'answer', stop: null, assessment: {
        claims: Object.fromEntries(value.assessment.claims.map(row => [row.draftSpanId, { keep: row.draftSpanId === 'd1',
          evidenceSpanId: row.evidenceSpanId, publication: null, support: row.support, basis: { note: row.basis.note } }])),
        requests: { r1: { status: 'addressed', draftSpanIds: ['d1'], basis: value.assessment.requests[0].basis } },
      } };
    const text = unwrapWebReviewOutput(JSON.stringify({ decision: native }), true, {
      draftSpanIds: ['d1', 'd6'], evidenceSpanIds: ['e15'], requestSpanIds: ['r1'],
    });
    const answer = parseWebFinalCandidatePruning(text, context, proof, false, () => false);

    assert.equal(answer.kind, 'final');
    assert(answer.kind === 'final' && answer.text.includes(retained.trim()));
    assert(!JSON.stringify(answer).includes(discarded));
    assert(!JSON.stringify(answer).includes('Array length preservation'));

    const incomplete = { ...native, assessment: { ...native.assessment,
        requests: { r1: { ...native.assessment.requests.r1, draftSpanIds: ['d6'] } } } };
    const missing = unwrapWebReviewOutput(JSON.stringify({ decision: incomplete }), true, {
      draftSpanIds: ['d1', 'd6'], evidenceSpanIds: ['e15'], requestSpanIds: ['r1'],
    });

    assert.equal(parseWebFinalCandidatePruning(missing, context, proof, true, () => true).kind, 'continue');
    assert.throws(() => parseWebFinalCandidatePruning(missing, context, proof, false, () => false), { code: 'web_citation_unverified' });
  });
});

describe('Web audit comparison bound to original assertion and shown quotation', () => {
  const inventory = { draftSpans: [{ id: 'd1', text: 'Example domains support documentation.' }],
    evidenceSpans: [{ id: 'e1', text: 'These domains are maintained for documentation purposes.' }] };
  const units = webAuditRequestSpans([], 'Explain the documented purpose.');
  const basis = { assertedSpanId: 'd1', shownQuote: 'maintained for documentation purposes', note: 'PRIVATE_BOUND_COMPARISON' };
  const value = () => ({ kind: 'final', blocks: [block], assessment: {
    claims: [{ ...claim, basis }], requests: [request],
  } });
  const check = (input: unknown) => validateWebAuditAssessment(input, inventory, units);
  const withBasis = (input: unknown) => ({ ...value(), assessment: { ...value().assessment, claims: [{ ...claim, basis: input }] } });

  it('binds a natural paraphrase to its complete immutable assertion without requiring that text in the output', () => {
    assert.equal(check(value()), 'accepted');
    assert.equal(inventory.draftSpans[0].text, 'Example domains support documentation.');
    assert(!JSON.stringify(value().assessment.claims[0].basis).includes(inventory.draftSpans[0].text));
  });

  it('rejects missing, forged, mistyped or mixed comparison fields', () => {
    for (const comparison of [{ ...basis, assertedSpanId: 'd2' }, { ...basis, assertedSpanId: ['d1'] },
    { ...basis, shownQuote: '' }, { ...basis, shownQuote: ['maintained for documentation purposes'] },
    { ...basis, note: '' }, { ...basis, note: ['PRIVATE'] }, { ...basis, extra: true },
    { ...basis, asserted: 'A shortened replacement claim' }, { assertedSpanId: 'd1', shownQuote: basis.shownQuote }]) {
      assert.throws(() => check(withBasis(comparison)), { code: 'web_citation_unverified' });
    }
  });

  it('requires revision rather than accepting a nonliteral or borrowed known-evidence quotation', () => {
    for (const shownQuote of ['Maintained for documentation purposes', 'Documentation is the sole permitted use']) {
      assert.equal(check(withBasis({ ...basis, shownQuote })), 'needsRevision');
    }

    const other = { ...inventory, evidenceSpans: [...inventory.evidenceSpans, { id: 'e2', text: 'Private service limitations.' }] };
    const input = withBasis({ ...basis, shownQuote: 'Private service limitations.' });

    assert.equal(validateWebAuditAssessment(input, other, units), 'needsRevision');
  });

  it('accepts URL metadata only for the exact canonical standalone server footer', () => {
    const url = 'https://www.iana.org/help/example-domains';
    const footer = `[www.iana.org](<${url}>)`;
    const metadata = { draftSpans: [{ id: 'd1', text: footer }], evidenceSpans: [{ ...inventory.evidenceSpans[0], url }] };
    const input = withBasis({ ...basis, shownQuote: url });

    assert.equal(validateWebAuditAssessment(input, metadata, units), 'accepted');

    for (const text of [footer, `${footer} `, `\n\n${footer}\n\n`]) {
      assert.equal(validateWebAuditAssessment(input, { ...metadata, draftSpans: [{ id: 'd1', text }] }, units), 'accepted');
    }

    for (const text of [inventory.draftSpans[0].text, `[IANA](<${url}>)`, url, `${footer}.`,
    `The article was published today. ${footer}`, `[www.iana.org](${url})`]) {
      assert.equal(validateWebAuditAssessment(input, { ...metadata, draftSpans: [{ id: 'd1', text }] }, units), 'needsRevision');
    }

    assert.equal(validateWebAuditAssessment(input, { ...metadata, evidenceSpans: inventory.evidenceSpans }, units), 'needsRevision');

    const wrongUrl = { ...metadata, evidenceSpans: [{ ...metadata.evidenceSpans[0], url: 'https://example.org/other' }] };

    assert.equal(validateWebAuditAssessment(input, wrongUrl, units), 'needsRevision');
  });

  it('validates every later forged claim and request before returning a quote-mismatch revision', () => {
    const first = { ...claim, basis: { ...basis, shownQuote: 'Flattened source text.' } };
    const extended = { ...inventory, draftSpans: [...inventory.draftSpans, { id: 'd2', text: 'Another claim.' }] };

    for (const later of [{ ...claim, draftSpanId: 'd999' }, { ...claim, draftSpanId: 'd2', evidenceSpanId: 'e999' },
    { ...claim, draftSpanId: 'd2', basis: { ...basis, assertedSpanId: 'd1' } }]) {
      const input = { ...value(), assessment: { claims: [first, later], requests: [] } };

      assert.throws(() => validateWebAuditAssessment(input, extended, units), { code: 'web_citation_unverified' });
    }

    const input = { ...value(), assessment: { claims: [first], requests: [{ ...request, requestSpanId: 'r999' }] } };

    assert.throws(() => check(input), { code: 'web_citation_unverified' });
  });

  it('allows a blank quote only for an explicitly not-shown null evidence assessment', () => {
    const negative = { ...claim, evidenceSpanId: null, publication: null, support: 'not_shown', basis: { ...basis, shownQuote: '' } };
    const input = { ...value(), assessment: { claims: [negative], requests: [request] } };

    assert.equal(check(input), 'needsRevision');

    for (const changed of [{ ...negative, publication: null, support: 'supported' }, { ...negative, evidenceSpanId: 'e1' },
    { ...negative, basis: { ...basis, shownQuote: 'invented' } }]) {
      assert.throws(() => check({ ...input, assessment: { ...input.assessment, claims: [changed] } }), { code: 'web_citation_unverified' });
    }
  });

  it('bounds quote plus note together and preserves the legacy comparison contract', () => {
    const shownQuote = 'x'.repeat(1000);
    const expanded = { ...inventory, evidenceSpans: [{ id: 'e1', text: shownQuote }] };
    const bounded = withBasis({ ...basis, shownQuote, note: 'n'.repeat(24) });

    assert.equal(validateWebAuditAssessment(bounded, expanded, units), 'accepted');

    const overflow = withBasis({ ...basis, shownQuote, note: 'n'.repeat(25) });

    assert.throws(() => validateWebAuditAssessment(overflow, expanded, units), { code: 'web_citation_unverified' });
    assert.equal(check(withBasis(claim.basis)), 'accepted');
  });

  it('validates malformed later rows before returning feedback for an already known gap', () => {
    const extended = { ...inventory, draftSpans: [...inventory.draftSpans, { id: 'd2', text: 'Another claim.' }] };
    const input = { ...value(), assessment: { claims: [
          { ...claim, basis, publication: null, support: 'not_shown' },
          { ...claim, draftSpanId: 'd2', basis: { ...basis, assertedSpanId: 'd1' } },
        ], requests: [] } };

    assert.throws(() => validateWebAuditAssessment(input, extended, units), { code: 'web_citation_unverified' });
    assert.throws(() => check({ ...value(), assessment: { claims: [{ ...claim, basis }, { ...claim, basis }], requests: [] } }),
      { code: 'web_citation_unverified' });
  });
});

describe('Web audit request and claim accounting', () => {
  it('requires an explicit asserted-versus-shown comparison rather than a flat positive gist', () => {
    const value = envelope();
    const comparison = { asserted: 'The original publication date is October 22.', shown: 'The article header supplies October 22 as publication.' };

    assert.equal(validate({ ...value, assessment: { ...value.assessment,
        claims: value.assessment.claims.map(item => ({ ...item, basis: comparison })) } }), 'needsRevision');
  });

  it('requires revision for known empty outcome witnesses but still validates every later request row', () => {
    for (const status of ['addressed', 'limited']) {
      const value = { ...envelope(), kind: status === 'limited' ? 'limitation' : 'final',
        ...(status === 'limited' ? { stop: { reason: 'scope_or_limit', detail: 'Further reading is outside scope.' } } : {}),
        assessment: { claims: [claim, secondClaim], requests: [{ ...request, status, draftSpanIds: [] }, unresolved] } };

      assert.equal(validate(value), 'needsRevision');

      for (const later of [{ ...unresolved, requestSpanId: 'forged' }, { ...unresolved, draftSpanIds: ['unknown'] },
      { ...unresolved, status: 'unknown' }, { ...unresolved, status: 'superseded' },
      { ...unresolved, status: 'addressed', draftSpanIds: ['d1', 'd1'] }]) {
        fails({ ...value, assessment: { ...value.assessment, requests: [value.assessment.requests[0], later] } });
      }
    }
  });

  it('preserves exact Unicode slices and separates prior context from the active request', () => {
    const prior = 'Explique map. Donnez ses arguments.';
    const latest = 'Répondez brièvement. 📖 Gardez les liens.';
    const units = webAuditRequestSpans([prior, latest], latest);

    assert.equal(units.filter(unit => !unit.active).map(unit => unit.text).join(''), prior);
    assert.equal(units.filter(unit => unit.active).map(unit => unit.text).join(''), latest);
    assert.deepEqual(units.map(unit => unit.id), ['r1', 'r2', 'r3', 'r4']);
  });

  it('does not duplicate the final user request when its existing context projection was shorter', () => {
    const latest = 'Read the article. ' + 'x'.repeat(1300);

    assert.equal(webAuditRequestSpans([latest.slice(0, 1200)], latest).map(unit => unit.text).join(''), latest);
  });

  it('retains compound requirements without pretending sentence segmentation identifies objectives', () => {
    const latest = 'Find the requested kind and explain its publication and event dates.';

    assert.deepEqual(webAuditRequestSpans([], latest), [{ id: 'r1', text: latest, active: true }]);
  });

  it('keeps the bounded inventory intact and fails instead of dropping the 201st request unit', () => {
    assert.equal(webAuditRequestSpans([], 'Read this. '.repeat(200)).length, 200);
    assert.throws(() => webAuditRequestSpans([], 'Read this. '.repeat(201)), { code: 'web_citation_unverified' });
    assert.deepEqual(webAuditRequestSpans([], ' '), []);
  });

  it('preserves context-only requests without fabricating an active request', () => {
    assert.deepEqual(webAuditRequestSpans(['Read the page.'], ''), [{ id: 'r1', text: 'Read the page.', active: false }]);

    const value = { kind: 'final', blocks: [block], assessment: { claims: [claim, secondClaim], requests: [] } };

    assert.equal(validateWebAuditAssessment(value, spans, []), 'accepted');
  });

  it('preserves a valid-stop limitation with no request text instead of requiring a nonexistent limited request row', () => {
    const value = { kind: 'limitation', blocks: [block], stop: { reason: 'scope_or_limit', detail: 'The requested detail is unverified.' },
      assessment: { claims: [claim, secondClaim], requests: [] } };

    assert.equal(validateWebAuditAssessment(value, spans, []), 'accepted');
    assert.equal(validateWebAuditAssessment({ ...value, assessment: { ...value.assessment, claims: [] } }, spans, []), 'needsRevision');
    assert.throws(() => validateWebAuditAssessment({ ...value, stop: { reason: ['scope_or_limit'], detail: 'Unverified.' } }, spans, []),
      { code: 'web_citation_unverified' });
  });

  it('exposes W-style omitted event accounting as revision rather than a sourced final answer', () => {
    assert.equal(validate(envelope()), 'needsRevision');

    const value = envelope();

    value.assessment.requests.pop();

    assert.equal(validate(value), 'needsRevision');
  });

  it('rejects incomplete inventories for publication while allowing only a revision decision', () => {
    const value = envelope();

    assert.equal(validate({ ...value, assessment: { claims: [claim], requests: [request] } }), 'needsRevision');
    assert.equal(validate({ ...value, assessment: { claims: [], requests: [] } }), 'needsRevision');
    assert.equal(validate({ ...value, assessment: { claims: [secondClaim], requests: [request] } }), 'needsRevision');
    fails({ ...value, assessment: { claims: [{ ...claim, draftSpanId: 'forged' }], requests: [] } });
    fails({ ...value, assessment: { claims: [claim, claim], requests: [] } });
    fails({ ...value, assessment: { claims: [claim, secondClaim, claim], requests: [] } });
    fails({ ...value, assessment: { claims: [], requests: [request, unresolved, request] } });
  });

  it('accepts a supported natural paraphrase without requiring literal source wording', () => {
    const inventory = { draftSpans: [{ id: 'd1', text: 'Example domains are maintained for documentation.' }],
      evidenceSpans: [{ id: 'e1', text: 'These domains are maintained for documentation purposes.' }] };
    const units = webAuditRequestSpans([], 'Explain the documented purpose.');
    const value = { kind: 'final', blocks: [block], assessment: { claims: [claim], requests: [request] } };

    assert.equal(validateWebAuditAssessment(value, inventory, units), 'accepted');
  });

  for (const support of ['broader_than_evidence', 'contradicted', 'not_shown']) {
    it(`requires revision when selected scope is assessed ${support}`, () => {
      const value = envelope();

      value.assessment.claims[0] = { ...claim, support };

      assert.equal(validate(value), 'needsRevision');
    });
  }

  it('allows not-shown null witnesses only for the corresponding negative verdict', () => {
    const value = envelope();
    const negative = { ...value, assessment: { ...value.assessment,
        claims: [{ ...claim, publication: null, support: 'not_shown', evidenceSpanId: null }, secondClaim] } };

    assert.equal(validate(negative), 'needsRevision');
    fails({ ...negative, assessment: { ...negative.assessment, claims: [{ ...claim, evidenceSpanId: null }, secondClaim] } });
  });

  it('binds positive support to the same immutable evidence witness selected for rendering', () => {
    const value = envelope();

    value.assessment.claims[0] = { ...claim, evidenceSpanId: 'e2' };
    fails(value);
  });

  it('accepts an explicit retained limitation but never upgrades it to final completion', () => {
    const value = envelope();
    const limitation = { ...value, kind: 'limitation', blocks: [block, { draftSpanId: 'd2', evidenceSpanId: 'e2' }],
      stop: { reason: 'no_useful_path', detail: 'No useful permitted source remains.' },
      assessment: { ...value.assessment, requests: [request, { ...unresolved, status: 'limited', draftSpanIds: ['d2'] }] } };

    assert.equal(validate(limitation), 'accepted');

    const { stop: _stop, ...final } = limitation;

    assert.equal(validate({ ...final, kind: 'final' }), 'needsRevision');
    assert.equal(validate({ ...limitation, assessment: value.assessment }), 'needsRevision');
  });

  it('retains the prior task for a constraints-only follow-up without requiring artificial prose', () => {
    const units = webAuditRequestSpans(['Explain the documented purpose.', 'Keep it brief.'], 'Keep it brief.');
    const value = { kind: 'final', blocks: [block], assessment: { claims: [claim, secondClaim], requests: [request,
          { ...unresolved, status: 'constraint_satisfied', basis: 'The complete selected answer is brief.' }] } };

    assert.equal(validateWebAuditAssessment(value, spans, units), 'accepted');
    assert.equal(validateWebAuditAssessment({ ...value, assessment: { ...value.assessment, requests: [
          { ...request, status: 'superseded', draftSpanIds: [] }, value.assessment.requests[1]] } }, spans, units), 'accepted');
    fails({ ...value, assessment: { ...value.assessment, requests: [request, { ...unresolved, status: 'superseded' }] } });
  });

  it('does not render or mutate private verdict notes', () => {
    const value = envelope();
    const before = JSON.stringify({ value, spans, requests });

    assert.equal(validate(value), 'needsRevision');
    assert.equal(JSON.stringify({ value, spans, requests }), before);
  });

  it('admits diagnostic notes beyond the brevity target within a separate 1024-character hard bound', () => {
    for (const length of [160, 165, 167, 1024]) {
      const value = envelope();

      value.assessment.claims[0] = { ...claim, basis: { asserted: 'x'.repeat(length - 1), shown: 'y' } };
      value.assessment.requests[0] = { ...request, basis: 'x'.repeat(length) };

      assert.equal(validate(value), 'needsRevision');
    }

    for (const basis of ['x'.repeat(1025), '', '   ', null, 123, ['Private note.'], { note: 'Private note.' }]) {
      const value = envelope();

      fails({ ...value, assessment: { ...value.assessment, claims: [{ ...claim, basis }, secondClaim] } });
      fails({ ...value, assessment: { ...value.assessment, requests: [{ ...request, basis }, unresolved] } });
    }

    for (const basis of [{ asserted: 'x', shown: 'y'.repeat(1024) }, { asserted: '', shown: 'Shown.' },
    { asserted: 'Claim.', shown: '   ' }, { asserted: 'Claim.' }, { shown: 'Shown.' },
    { asserted: ['Claim.'], shown: 'Shown.' }, { asserted: 'Claim.', shown: 123 },
    { asserted: 'Claim.', shown: 'Shown.', extra: true }]) {
      const value = envelope();

      fails({ ...value, assessment: { ...value.assessment, claims: [{ ...claim, basis }, secondClaim] } });
    }
  });

  it('returns revision for a request witnessed only by a known discarded claim without publishing that claim', () => {
    const value = envelope();
    const discarded = { ...request, draftSpanIds: ['d2'] };

    assert.equal(validate({ ...value, assessment: { ...value.assessment,
        requests: [discarded, unresolved] } }), 'needsRevision');
    fails({ ...value, assessment: { ...value.assessment,
        requests: [discarded, { ...unresolved, requestSpanId: 'forged' }] } });
    fails({ ...value, assessment: { ...value.assessment,
        requests: [{ ...discarded, draftSpanIds: ['d999'] }, unresolved] } });
  });

  const malformed = [
    null, {}, [], { ...envelope(), extra: true }, { ...envelope(), kind: 'continue' },
    { ...envelope(), assessment: undefined },
    { ...envelope(), assessment: { ...envelope().assessment, extra: true } },
    { ...envelope(), assessment: { ...envelope().assessment, claims: [claim, claim] } },
    { ...envelope(), assessment: { ...envelope().assessment, requests: [request, request] } },
    { ...envelope(), assessment: { ...envelope().assessment, requests: [{ ...request, draftSpanIds: ['d1', 'd1'] }, unresolved] } },
    { ...envelope(), assessment: { ...envelope().assessment, requests: [{ ...request, requestSpanId: 'r999' }, unresolved] } },
    { ...envelope(), assessment: { ...envelope().assessment, claims: [{ ...claim, evidenceSpanId: 'e999' }, secondClaim] } },
    { ...envelope(), assessment: { ...envelope().assessment, claims: [{ ...claim, basis: 'x'.repeat(1025) }, secondClaim] } },
    { ...envelope(), assessment: { ...envelope().assessment, claims: [{ ...claim, basis: '' }, secondClaim] } },
    { ...envelope(), assessment: { ...envelope().assessment, claims: [{ ...claim, publication: null, support: ['supported'] }, secondClaim] } },
    { ...envelope(), assessment: { ...envelope().assessment, claims: [{ ...claim, draftSpanId: 1 }, secondClaim] } },
    { ...envelope(), assessment: { ...envelope().assessment, requests: [{ ...request, status: ['addressed'] }, unresolved] } },
    { ...envelope(), assessment: { ...envelope().assessment, requests: [{ ...request, basis: { note: 'forged' } }, unresolved] } },
    { ...envelope(), blocks: [{ ...block, evidenceSpanId: ['e1'] }] },
    { ...envelope(), blocks: [{ ...block, draftSpanId: 'd999' }] },
    { ...envelope(), kind: 'limitation', stop: { reason: ['no_useful_path'], detail: 'No path.' } },
  ];

  for (const [index, value] of malformed.entries()) it(`rejects malformed or forged assessment ${index + 1}`, () => fails(value));
});
