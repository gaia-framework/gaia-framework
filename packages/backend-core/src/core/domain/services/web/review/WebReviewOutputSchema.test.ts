import assert from 'node:assert/strict';
import { z } from 'zod';
import { webReviewOutputSchema, unwrapWebReviewOutput, type WebReviewOutputInventory } from './WebReviewOutputSchema.js';
import { parseWebFinalCandidateReview, parseWebFinalCandidatePruning, webFinalCandidatePruningData, webFinalCandidateReviewData } from './candidate/WebFinalCandidateReviewPolicy.js';
import { validateWebAuditAssessment } from './audit/WebAuditAssessmentPolicy.js';

describe('Provider-constrained private web review output', () => {
  const inventory = { draftSpanIds: ['d1', 'd2', 'd3'], requestSpanIds: ['r1'], evidenceSpanIds: ['e1'] };
  const claim = { keep: true, evidenceSpanId: 'e1', publication: null, support: 'supported', basis: { note: 'PRIVATE_COMPARISON' } };
  const request = { status: 'addressed', draftSpanIds: ['d1', 'd2', 'd3'], basis: 'PRIVATE_REQUEST' };
  const audit = { kind: 'answer', stop: null, assessment: { claims: { d1: claim, d2: claim, d3: claim }, requests: { r1: request } } };
  const synthesis = { kind: 'final', answer: 'A claim.', citations: [{ sourceRef: 'source' }] };
  const validate = (decision: unknown, ids?: WebReviewOutputInventory, requestIds?: readonly string[]) =>
    z.fromJSONSchema(webReviewOutputSchema(ids, requestIds).schema).safeParse({ decision }).success;
  const decode = (decision: unknown, ids = inventory) => JSON.parse(unwrapWebReviewOutput(JSON.stringify({ decision }), true, ids));
  const spans = { draftSpans: inventory.draftSpanIds.map(id => ({ id, text: 'A claim.' })), evidenceSpans: [{ id: 'e1', text: 'A passage.' }] };
  const requests = [{ id: 'r1', text: 'Summarize.', active: true }];
  const fails = (fn: () => unknown) => assert.throws(fn, { code: 'web_citation_unverified' });

  it('constrains synthesis, keyed audit, limitation and authorized research variants', () => {
    assert(validate(synthesis));
    assert(validate({ kind: 'limitation', answer: 'No evidence.', citations: [] }));
    assert(validate(audit, inventory));
    assert(validate({ ...audit, stop: { reason: 'no_useful_path', detail: 'No useful path.' } }, inventory));
    assert(!validate({ kind: 'revise', reason: 'missing_objective' }, inventory));
    assert(!validate({ kind: 'revise', reason: 'publication_unverified' }, inventory));
    assert(!validate({ kind: 'revise', reason: 'missing_objective' }));

    for (const ids of [undefined, inventory]) for (const plan of [
      { kind: 'search', basedOnInvocationId: 'search', query: 'new terms' }, { kind: 'find', sourceRef: 'source', text: 'literal' },
      { kind: 'open', sourceRef: 'source', startLine: null, lineCount: 80 }, { kind: 'follow_link', sourceRef: 'source', linkId: 'link_1' },
    ]) assert(validate({ kind: 'continue', plan }, ids));
  });

  it('rejects CB unbound native revision vetoes in both the schema and decoder without changing legacy text', () => {
    for (const reason of ['missing_objective', 'unsupported_claim', 'missing_limitation', 'publication_unverified']) {
      const revise = { kind: 'revise', reason };

      assert(!validate(revise, inventory));
      fails(() => decode(revise));

      const legacy = JSON.stringify(revise);

      assert.equal(unwrapWebReviewOutput(legacy, false, inventory), legacy);
    }
  });

  it('requires full native accounting even when every draft is unselectable and the request remains unresolved', () => {
    for (const support of ['broader_than_evidence', 'contradicted', 'not_shown']) {
      const value = { ...audit, assessment: {
          claims: Object.fromEntries(inventory.draftSpanIds.map(id => [id, { ...claim, keep: false, support,
            evidenceSpanId: support === 'not_shown' ? null : 'e1' }])),
          requests: { r1: { status: 'unresolved', draftSpanIds: [], basis: 'No selectable span completes this request.' } },
        } };

      assert(validate(value, inventory));

      const decoded = decode(value);

      assert.deepEqual(decoded.blocks, []);
      assert.deepEqual(decoded.assessment.claims.map((row: { draftSpanId: string }) => row.draftSpanId), inventory.draftSpanIds);
      assert.deepEqual(decoded.assessment.requests, [{ requestSpanId: 'r1', ...value.assessment.requests.r1 }]);
      assert.equal(validateWebAuditAssessment(decoded, spans, requests), 'needsRevision');

      const forged = { ...value, assessment: { ...value.assessment,
          claims: { ...value.assessment.claims, d3: { ...claim, keep: false, evidenceSpanId: 'unknown' } } } };

      assert(!validate(forged, inventory));
      fails(() => validateWebAuditAssessment(decode(forged), spans, requests));

      const malformed = { ...value, assessment: { ...value.assessment,
          claims: { ...value.assessment.claims, d3: { ...claim, keep: 'false' } } } };

      assert(!validate(malformed, inventory));
      fails(() => decode(malformed));

      const forgedRequest = { ...value, assessment: { ...value.assessment,
          requests: { r1: { ...value.assessment.requests.r1, draftSpanIds: ['unknown'] } } } };

      fails(() => validateWebAuditAssessment(decode(forgedRequest), spans, requests));
    }
  });

  it('binds BV native evidence references to shown evidence IDs rather than source or other handle namespaces', () => {
    const sourceRef = 'e8e0f316-43e2-4ee0-9c01-89eb641da1da';
    const decision = (row: unknown) => ({ ...audit, assessment: { ...audit.assessment,
        claims: { ...audit.assessment.claims, d1: row } } });
    const publication = { role: 'original_publication', evidenceSpanId: 'e1', value: 'October 23, 2026' };

    assert(validate(decision({ ...claim, publication }), inventory));
    assert(validate(decision({ ...claim, evidenceSpanId: null }), inventory));

    for (const id of [sourceRef, 'd1', 'r1', 'unknown']) {
      const wrongClaim = decision({ ...claim, evidenceSpanId: id });
      const wrongPublication = decision({ ...claim, publication: { ...publication, evidenceSpanId: id } });

      assert(!validate(wrongClaim, inventory));
      assert(!validate(wrongPublication, inventory));
      // A nonconforming provider response remains subject to unchanged strict domain validation.
      fails(() => validateWebAuditAssessment(decode(wrongClaim), spans, requests));
      fails(() => validateWebAuditAssessment(decode(wrongPublication), spans, requests));
    }

    const empty = { ...inventory, evidenceSpanIds: [] };

    assert(!validate(decision(claim), empty));
    assert(!validate(decision({ ...claim, evidenceSpanId: null, publication }), empty));

    const noWitnesses = { ...audit, assessment: { ...audit.assessment,
        claims: Object.fromEntries(inventory.draftSpanIds.map(id => [id, { ...claim, evidenceSpanId: null, publication: null }])) } };

    assert(validate(noWitnesses, empty));
    assert(!JSON.stringify(webReviewOutputSchema(empty)).includes('"enum":[]'));
  });

  it('requires keyed request-evidence roles on every supplied-inventory synthesis decision', () => {
    const ids = ['r1', 'r2'];
    const requestEvidence = { r1: 'article_publication', r2: 'other' };

    for (const decision of [synthesis, { ...synthesis, kind: 'limitation' },
      { kind: 'continue', plan: { kind: 'search', basedOnInvocationId: 'search', query: 'new terms' } },
      { kind: 'continue', plan: { kind: 'find', sourceRef: 'source', text: 'literal' } },
      { kind: 'continue', plan: { kind: 'open', sourceRef: 'source', startLine: null, lineCount: 80 } },
      { kind: 'continue', plan: { kind: 'follow_link', sourceRef: 'source', linkId: 'link_1' } },
    ]) {
      assert(!validate(decision, undefined, ids));

      const value = { ...decision, requestEvidence };

      assert(validate(value, undefined, ids));

      const decoded = JSON.parse(unwrapWebReviewOutput(JSON.stringify({ decision: value }), true, undefined, ids));

      assert.deepEqual(decoded.requestEvidence, requestEvidence);
    }

    assert(!validate({ ...audit, requestEvidence }, inventory));
    fails(() => decode({ ...audit, requestEvidence }));
  });

  it('presents request obligations before formulation in native output without changing decoded authority', () => {
    const ids = ['r1', 'r2'];
    const schema = webReviewOutputSchema(undefined, ids).schema as {
      properties: { decision: { anyOf: { properties: Record<string, unknown>; required: string[] }[] } };
    };
    const variants = schema.properties.decision.anyOf;

    for (const [index, content] of ['answer', 'answer', 'plan'].entries()) {
      const keys = Object.keys(variants[index].properties);

      assert(keys.indexOf('requestEvidence') < keys.indexOf(content));
      assert(variants[index].required.includes('requestEvidence'));
    }

    const decision = { kind: 'limitation', requestEvidence: { r1: 'article_publication', r2: 'other' },
      answer: 'Original publication is unverified.', citations: [{ sourceRef: 'source' }] };

    assert(validate(decision, undefined, ids));
    assert.deepEqual(JSON.parse(unwrapWebReviewOutput(JSON.stringify({ decision }), true, undefined, ids)), decision);
    fails(() => unwrapWebReviewOutput(JSON.stringify({ decision: { ...decision,
        requestEvidence: { r1: 'other', invented: 'article_publication' } } }), true, undefined, ids));
  });

  it('allows bounded advisory navigation and attribution roles on every synthesis variant without audit authority', () => {
    const ids = ['r4', 'r9', 'r6'];
    const requestEvidence = { r4: 'research_navigation', r9: 'source_attribution', r6: 'other' };

    for (const decision of [synthesis, { ...synthesis, kind: 'limitation' },
      { kind: 'continue', plan: { kind: 'open', sourceRef: 'source', startLine: null, lineCount: null } }]) {
      const value = { ...decision, requestEvidence };

      assert(validate(value, undefined, ids));

      const decoded = JSON.parse(unwrapWebReviewOutput(JSON.stringify({ decision: value }), true, undefined, ids));

      assert.deepEqual(decoded.requestEvidence, requestEvidence);
      assert(!Object.hasOwn(decoded, 'assessment'));
    }

    assert(!validate({ ...audit, requestEvidence }, inventory));
    fails(() => decode({ ...audit, requestEvidence }));

    for (const role of [['research_navigation'], { role: 'source_attribution' }, 'navigation', 'SOURCE_ATTRIBUTION']) {
      const value = { ...synthesis, requestEvidence: { ...requestEvidence, r4: role } };

      assert(!validate(value, undefined, ids));
      fails(() => unwrapWebReviewOutput(JSON.stringify({ decision: value }), true, undefined, ids));
    }

    assert.equal((JSON.stringify(webReviewOutputSchema(undefined, ids)).match(/"research_navigation"/gu) ?? []).length, 1);
  });

  it('rejects omitted, invented, coerced or prose request-evidence roles before decoding synthesis', () => {
    const ids = ['r1', 'r2'];

    for (const requestEvidence of [undefined, null, [], 'article_publication', {},
      { r1: 'article_publication' }, { r1: 'article_publication', r2: 'other', r3: 'other' },
      { r1: ['article_publication'], r2: 'other' }, { r1: { role: 'article_publication' }, r2: 'other' },
      { r1: 'article_publication', r2: 'Date verified.' }, { r1: true, r2: 'other' },
    ]) {
      const decision = { ...synthesis, requestEvidence };

      assert(!validate(decision, undefined, ids));
      fails(() => unwrapWebReviewOutput(JSON.stringify({ decision }), true, undefined, ids));
    }

    const duplicate = '{"decision":{"kind":"final","answer":"A claim.","citations":[],"requestEvidence":{"r1":"other","r1":"article_publication","r2":"other"}}}';

    fails(() => unwrapWebReviewOutput(duplicate, true, undefined, ids));
  });

  it('bounds synthesis request inventories and supports exact empty declarations without changing the legacy API', () => {
    const empty = { ...synthesis, requestEvidence: {} };

    assert(validate(empty, undefined, []));
    assert.deepEqual(JSON.parse(unwrapWebReviewOutput(JSON.stringify({ decision: empty }), true, undefined, [])), empty);
    assert(validate(synthesis));
    assert(!validate(empty));

    const maximum = Array.from({ length: 200 }, (_, i) => `r${i + 1}`);

    assert(JSON.stringify(webReviewOutputSchema(undefined, maximum)).length < 64000);

    for (const ids of [['r1', 'r1'], [''], ['x'.repeat(201)], [...maximum, 'r201']]) {
      fails(() => webReviewOutputSchema(undefined, ids));
      fails(() => unwrapWebReviewOutput(JSON.stringify({ decision: empty }), true, undefined, ids));
    }
  });

  it('uses one explicit native answer intent with null or a valid stop, rejecting old coupled kind fields', () => {
    const answer = { ...audit, kind: 'answer' };

    assert(validate(answer, inventory));
    assert.equal(decode(answer).kind, 'final');

    const stop = { reason: 'no_useful_path', detail: 'No permitted path remains.' };
    const limited = { ...answer, stop, assessment: { ...answer.assessment,
        requests: { r1: { ...request, status: 'limited' } } } };

    assert(validate(limited, inventory));
    assert.equal(decode(limited).kind, 'limitation');
    assert.equal(validateWebAuditAssessment(decode(limited), spans, requests), 'accepted');

    for (const kind of ['final', 'limitation']) {
      assert(!validate({ ...answer, kind }, inventory));
      fails(() => decode({ ...answer, kind }));
    }

    const wrongStop = { ...limited, stop: { reason: 'constraint_satisfaction', detail: 'Not an allowed reason.' } };

    assert(!validate(wrongStop, inventory));
    fails(() => validateWebAuditAssessment(decode(wrongStop), spans, requests));
  });

  it('rejects AQ three-draft/four-claim duplicate rows, omitted/extra IDs and inner identity overrides', () => {
    const assessments = [
      { claims: [{ ...claim, draftSpanId: 'd1', publication: null, support: 'not_shown' }, { ...claim, draftSpanId: 'd1' }, { ...claim, draftSpanId: 'd2' }, { ...claim, draftSpanId: 'd3' }], requests: audit.assessment.requests },
      { ...audit.assessment, claims: { d1: claim, d2: claim } },
      { ...audit.assessment, claims: { ...audit.assessment.claims, d4: claim } },
      { ...audit.assessment, requests: {} }, { ...audit.assessment, requests: { r1: request, r2: request } },
      { ...audit.assessment, claims: { ...audit.assessment.claims, d1: { ...claim, draftSpanId: 'd2' } } },
      { ...audit.assessment, requests: { r1: { ...request, requestSpanId: 'r2' } } },
    ];

    for (const assessment of assessments) {
      const value = { ...audit, assessment };

      assert(!validate(value, inventory));
      fails(() => decode(value));
    }

    fails(() => decode({ ...audit, blocks: [] }));
  });

  it('requires scalar boolean keep and exact row keys', () => {
    for (const value of [{ ...claim, keep: 'true' }, { ...claim, keep: 1 }, { ...claim, extra: true },
    { evidenceSpanId: 'e1', publication: null, support: 'supported', basis: claim.basis },
    { ...claim, basis: { ...claim.basis, assertedSpanId: 'd2' } }]) {
      const decision = { ...audit, assessment: { ...audit.assessment, claims: { ...audit.assessment.claims, d1: value } } };

      assert(!validate(decision, inventory));
      fails(() => decode(decision));
    }
  });

  it('accepts only note-only native basis and injects the complete asserted-span identity server-side', () => {
    const note = 'A concise comparison may paraphrase the source without copying its Markdown or apostrophes.';
    const value = { ...audit, assessment: { ...audit.assessment, claims: Object.fromEntries(inventory.draftSpanIds.map(id => [id, { ...claim, basis: { note } }])) } };

    assert(validate(value, inventory));

    const decoded = decode(value);

    assert.deepEqual(decoded.assessment.claims[0].basis, { assertedSpanId: 'd1', note });
    assert.equal(validateWebAuditAssessment(decoded, spans, requests), 'accepted');

    const old = { ...value, assessment: { ...value.assessment, claims: { ...value.assessment.claims, d1: { ...claim, basis: { note, shownQuote: 'A passage.' } } } } };

    assert(!validate(old, inventory));
    fails(() => decode(old));
  });

  it('still corrects an actual invalid user-visible quotation and rejects forged witnesses with note-only private assessment', () => {
    const exact = 'Published October 22, 2026 at 8:00 AM EDT';
    const url = 'https://example.org/article';
    const view = { searches: [], sources: [], unobservedUrls: [], managedUrls: [url], evidence: [
        { sourceRef: 'article', url, observedKind: 'extracted_page' as const, content: exact },
      ] };
    const review = webFinalCandidateReviewData(view, ['Verify original publication.'], '', true);

    for (const draft of [`The page says "${exact.replace('2026 at', '2026, at')}".`, `Die Seite sagt: „${exact}`]) {
      const data = webFinalCandidatePruningData(review.payload, draft);
      const ids = { draftSpanIds: data.spans.draftSpans.map(span => span.id), evidenceSpanIds: data.spans.evidenceSpans.map(span => span.id),
        requestSpanIds: data.spans.requestSpans.map(span => span.id) };
      const value = { kind: 'answer', stop: null, assessment: {
          claims: Object.fromEntries(ids.draftSpanIds.map(id => [id, { keep: true, evidenceSpanId: ids.evidenceSpanIds[0], publication: null, support: 'supported', basis: { note: 'The full claim is compared against the page header.' } }])),
          requests: Object.fromEntries(ids.requestSpanIds.map(id => [id, { status: 'addressed', draftSpanIds: ids.draftSpanIds, basis: 'The header is described.' }])),
        } };
      const decoded = unwrapWebReviewOutput(JSON.stringify({ decision: value }), true, ids);
      const feedback = parseWebFinalCandidatePruning(decoded, review.context, data.spans, true, () => true);

      assert.equal(feedback.kind, 'continue');
      assert.equal(feedback.kind === 'continue' && feedback.correction, 'unobserved_quote');
      fails(() => parseWebFinalCandidatePruning(decoded, review.context, data.spans, false, () => true));
      fails(() => parseWebFinalCandidatePruning(decoded, review.context, data.spans, true, () => false));

      const forged = { ...value, assessment: { ...value.assessment, claims: Object.fromEntries(ids.draftSpanIds.map(id => [id, { ...value.assessment.claims[id], evidenceSpanId: 'unknown' }])) } };

      fails(() => parseWebFinalCandidatePruning(unwrapWebReviewOutput(JSON.stringify({ decision: forged }), true, ids), review.context, data.spans, true, () => true));
    }
  });

  it('accepts native-audit terminal comma and period styling around exact shown headline words', () => {
    const exact = 'AI Agents Are Logging Into Bank Accounts And Banks Can’t Tell';
    const url = 'https://example.org/article';
    const view = { searches: [], sources: [], unobservedUrls: [], managedUrls: [url], evidence: [
        { sourceRef: 'article', url, observedKind: 'extracted_page' as const, content: `# ${exact}` },
      ] };
    const review = webFinalCandidateReviewData(view, ['Identify the article.'], '', false);

    for (const punctuation of [',', '.']) {
      const draft = `The article is titled “${exact}${punctuation}”`;
      const data = webFinalCandidatePruningData(review.payload, draft);
      const ids = { draftSpanIds: data.spans.draftSpans.map(span => span.id), evidenceSpanIds: data.spans.evidenceSpans.map(span => span.id),
        requestSpanIds: data.spans.requestSpans.map(span => span.id) };
      const value = { kind: 'answer', stop: null, assessment: {
          claims: Object.fromEntries(ids.draftSpanIds.map(id => [id, { keep: true, evidenceSpanId: ids.evidenceSpanIds[0], publication: null, support: 'supported', basis: { note: 'The exact shown headline is identified.' } }])),
          requests: Object.fromEntries(ids.requestSpanIds.map(id => [id, { status: 'addressed', draftSpanIds: ids.draftSpanIds, basis: 'The article is identified.' }])),
        } };

      assert(validate(value, ids));

      const decoded = unwrapWebReviewOutput(JSON.stringify({ decision: value }), true, ids);

      assert.deepEqual(parseWebFinalCandidatePruning(decoded, review.context, data.spans, false, () => false),
        { kind: 'final', text: `${draft}\n\n[example.org](<${url}>)` });
    }
  });

  it('keeps retained AS invalid evidence and claim states subject to strict runtime validation', () => {
    const ids = { draftSpanIds: ['d7'], requestSpanIds: [], evidenceSpanIds: ['e1'] };
    const decision = (row: unknown) => ({ kind: 'answer', stop: null, assessment: { claims: { d7: row }, requests: {} } });
    const actual = { ...spans, draftSpans: [{ id: 'd7', text: 'A claim.' }] };
    const missing = decision({ ...claim, evidenceSpanId: null });

    assert(validate(missing, ids));
    assert.equal(validateWebAuditAssessment(decode(missing, ids), actual, []), 'needsRevision');

    const forged = decision({ ...claim, evidenceSpanId: 'forged' });

    assert(!validate(forged, ids));
    fails(() => validateWebAuditAssessment(decode(forged, ids), actual, []));

    for (const support of ['broader_than_evidence', 'contradicted']) {
      const row = { ...claim, support };

      assert(validate(decision(row), ids));
      assert.equal(validateWebAuditAssessment(decode(decision(row), ids), actual, []), 'needsRevision');
    }

    const noEvidence = { ...ids, evidenceSpanIds: [] };

    assert(!validate(decision(claim), noEvidence));
    fails(() => validateWebAuditAssessment(decode(decision(claim), noEvidence), { ...actual, evidenceSpans: [] }, []));

    const unavailable = decision({ ...claim, keep: false, evidenceSpanId: null, publication: null, support: 'not_shown', basis: { note: 'No evidence.' } });

    assert(validate(unavailable, noEvidence));
    assert.equal(validateWebAuditAssessment(decode(unavailable, noEvidence), { ...actual, evidenceSpans: [] }, []), 'needsRevision');
  });

  it('keeps the retained AT 7-draft/58-evidence/9-request grammar flat while enforcing every keyed row and source at runtime', () => {
    const ids = { draftSpanIds: Array.from({ length: 7 }, (_, i) => `d${i + 1}`),
      evidenceSpanIds: Array.from({ length: 58 }, (_, i) => `e${i + 1}`), requestSpanIds: Array.from({ length: 9 }, (_, i) => `r${i + 1}`) };
    const schema = webReviewOutputSchema(ids);

    assert.notDeepEqual(schema, webReviewOutputSchema({ ...ids, evidenceSpanIds: ['e1'] }));
    assert.equal((JSON.stringify(schema).match(/"e58"/gu) ?? []).length, 1);
    assert(JSON.stringify(schema).length < 5000);

    const value = { kind: 'answer', stop: null, assessment: {
        claims: Object.fromEntries(ids.draftSpanIds.map(id => [id, { ...claim, evidenceSpanId: 'e58' }])),
        requests: Object.fromEntries(ids.requestSpanIds.map(id => [id, { status: 'constraint_satisfied', draftSpanIds: [], basis: 'A procedural constraint.' }])),
      } };

    assert(validate(value, ids));

    const actual = { draftSpans: ids.draftSpanIds.map(id => ({ id, text: 'A claim.' })),
      evidenceSpans: ids.evidenceSpanIds.map(id => ({ id, text: 'A passage.' })) };
    const objectives = ids.requestSpanIds.map(id => ({ id, text: 'Use the requested format.', active: true }));

    assert.equal(validateWebAuditAssessment(decode(value, ids), actual, objectives), 'accepted');

    const omitted = { ...value, assessment: { ...value.assessment, claims: Object.fromEntries(Object.entries(value.assessment.claims).slice(1)) } };

    assert(!validate(omitted, ids));
    fails(() => decode(omitted, ids));

    const forged = { ...value, assessment: { ...value.assessment, claims: { ...value.assessment.claims, d7: { ...claim, evidenceSpanId: 'unknown' } } } };

    assert(!validate(forged, ids));
    fails(() => validateWebAuditAssessment(decode(forged, ids), actual, objectives));
  });

  it('derives legacy identities and kept blocks in immutable server draft order', () => {
    const decision = decode({ ...audit, assessment: { claims: {
          d3: claim, d2: { ...claim, keep: false, evidenceSpanId: null, publication: null, support: 'not_shown', basis: { note: 'No passage.' } }, d1: claim,
        }, requests: { r1: { ...request, draftSpanIds: ['d1', 'd3'] } } } });

    assert.deepEqual(decision.blocks, [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }, { draftSpanId: 'd3', evidenceSpanId: 'e1' }]);
    assert.deepEqual(decision.assessment.claims.map((item: { draftSpanId: string }) => item.draftSpanId), inventory.draftSpanIds);
    assert.deepEqual(decision.assessment.requests, [{ requestSpanId: 'r1', ...request, draftSpanIds: ['d1', 'd3'] }]);
    assert(!JSON.stringify(decision).includes('"keep"'));
    assert.equal(validateWebAuditAssessment(decision, spans, requests), 'accepted');
  });

  it('keeps known discarded witnesses recoverable but later forged rows and invalid values hard failures', () => {
    const dropped = { ...audit, assessment: { ...audit.assessment, claims: { ...audit.assessment.claims,
          d1: { ...claim, keep: false, evidenceSpanId: null, publication: null, support: 'not_shown', basis: { note: 'No passage.' } } } } };

    assert.equal(validateWebAuditAssessment(decode(dropped), spans, requests), 'needsRevision');

    const two = { ...inventory, requestSpanIds: ['r1', 'r2'] };
    const forged = decode({ ...dropped, assessment: { ...dropped.assessment,
        requests: { r1: request, r2: { ...request, draftSpanIds: ['forged'] } } } }, two);

    fails(() => validateWebAuditAssessment(forged, spans, [...requests, { ...requests[0], id: 'r2' }]));

    const missing = decode({ ...audit, assessment: { ...audit.assessment,
        claims: { ...audit.assessment.claims, d1: { ...claim, evidenceSpanId: null } } } });

    assert.equal(validateWebAuditAssessment(missing, spans, requests), 'needsRevision');

    for (const replacement of [{ ...claim, evidenceSpanId: 'forged' }, { ...claim, publication: null, support: 'looks_correct' }]) {
      const decoded = decode({ ...audit, assessment: { ...audit.assessment, claims: { ...audit.assessment.claims, d1: replacement } } });

      fails(() => validateWebAuditAssessment(decoded, spans, requests));
    }

    const negative = decode({ ...audit, assessment: { ...audit.assessment,
        claims: { ...audit.assessment.claims, d1: { ...claim, publication: null, support: 'broader_than_evidence' } } } });

    assert.equal(validateWebAuditAssessment(negative, spans, requests), 'needsRevision');
  });

  it('requires declared stop intent and leaves malformed stop values for strict domain rejection', () => {
    assert(!Object.hasOwn(decode(audit), 'stop'));

    for (const stop of [false, 0, '', {}, { reason: 'no_useful_path' }, { reason: 'no_useful_path', detail: 'No path.', extra: true }]) {
      assert(!validate({ ...audit, stop }, inventory));
      fails(() => validateWebAuditAssessment(decode({ ...audit, stop }), spans, requests));
    }

    const { stop: _stop, ...withoutStop } = audit;

    fails(() => decode(withoutStop));
  });

  it('unwraps exactly the transport envelope and declared null open paging fields; leaves legacy text unchanged', () => {
    const wrapped = { decision: { kind: 'continue', plan: { kind: 'open', sourceRef: 'source', startLine: 1, lineCount: null } } };

    assert.deepEqual(JSON.parse(unwrapWebReviewOutput(JSON.stringify(wrapped), true, inventory)), {
      kind: 'continue', plan: { kind: 'open', sourceRef: 'source', startLine: 1 },
    });

    const text = JSON.stringify(synthesis);

    assert.equal(unwrapWebReviewOutput(text, false), text);

    for (const value of [synthesis, { decision: synthesis, extra: true }, { decision: null }, { decision: [] }]) fails(() => unwrapWebReviewOutput(JSON.stringify(value), true));
  });

  it('supports empty inventories and bounds each inventory at 200 unique bounded server IDs', () => {
    const empty = { draftSpanIds: [], requestSpanIds: [], evidenceSpanIds: [] };
    const decision = { ...audit, assessment: { claims: {}, requests: {} } };

    assert(validate(decision, empty));
    assert.deepEqual(decode(decision, empty).blocks, []);

    const maximum = { draftSpanIds: Array.from({ length: 200 }, (_, i) => `d${i + 1}`), requestSpanIds: Array.from({ length: 200 }, (_, i) => `r${i + 1}`),
      evidenceSpanIds: Array.from({ length: 200 }, (_, i) => `e${i + 1}`) };

    assert(JSON.stringify(webReviewOutputSchema(maximum)).length < 32000);
    assert.equal((JSON.stringify(webReviewOutputSchema(maximum)).match(/"e200"/gu) ?? []).length, 1);

    for (const invalid of [{ ...maximum, draftSpanIds: [...maximum.draftSpanIds, 'd201'] }, { ...maximum, requestSpanIds: [...maximum.requestSpanIds, 'r201'] },
    { ...maximum, evidenceSpanIds: [...maximum.evidenceSpanIds, 'e201'] }, { ...empty, evidenceSpanIds: ['e1', 'e1'] },
    { ...empty, draftSpanIds: ['d1', 'd1'] }, { ...empty, requestSpanIds: ['r1', 'r1'] }, { ...empty, draftSpanIds: [''] }, { ...empty, requestSpanIds: ['x'.repeat(201)] }]) {
      fails(() => webReviewOutputSchema(invalid));
      fails(() => decode(decision, invalid));
    }
  });

  it('rejects raw duplicate inventory keys rather than accepting a last verdict', () => {
    const verdict = JSON.stringify(claim);
    const text = `{"decision":{"kind":"answer","stop":null,"assessment":{"claims":{"d1":${verdict},"d1":${verdict},"d2":${verdict},"d3":${verdict}},"requests":{"r1":${JSON.stringify(request)}}}}}`;

    fails(() => unwrapWebReviewOutput(text, true, inventory));
  });

  it('renders only exact authorized prose without private transport selectors or comparisons', () => {
    const url = 'https://example.org/documentation';
    const draft = `The resources are provided for demonstrations. [Source](${url})`;
    const review = webFinalCandidateReviewData({ searches: [], sources: [], unobservedUrls: [], managedUrls: [url], evidence: [
        { sourceRef: 'actual-source', url, observedKind: 'extracted_page', content: 'The resources are provided for demonstrations.' },
      ] }, ['Summarize the purpose.'], '', true);
    const data = webFinalCandidatePruningData(review.payload, draft);
    const ids = { draftSpanIds: data.spans.draftSpans.map(span => span.id), requestSpanIds: data.spans.requestSpans.map(span => span.id),
      evidenceSpanIds: data.spans.evidenceSpans.map(span => span.id) };
    const value = { kind: 'answer', stop: null, assessment: {
        claims: Object.fromEntries(ids.draftSpanIds.map(id => [id, { ...claim, evidenceSpanId: data.spans.evidenceSpans[0].id,
          basis: { note: 'PRIVATE_COMPARISON' } }])),
        requests: Object.fromEntries(ids.requestSpanIds.map(id => [id, { ...request, draftSpanIds: ids.draftSpanIds }])),
      } };
    const snapshot = JSON.stringify(value);
    const decoded = unwrapWebReviewOutput(JSON.stringify({ decision: value }), true, ids);
    const rendered = parseWebFinalCandidatePruning(decoded, review.context, data.spans, false, () => false);

    assert.equal(rendered.kind, 'final');

    if (rendered.kind !== 'final') assert.fail('Expected the retained supported summary.');

    assert(rendered.text.includes('The resources are provided for demonstrations.'));
    assert(rendered.text.includes(url));

    for (const hidden of ['PRIVATE_COMPARISON', 'PRIVATE_REQUEST', 'assessment', 'keep', 'draftSpanId', 'assertedSpanId']) assert(!rendered.text.includes(hidden));

    assert.equal(JSON.stringify(value), snapshot);

    const limitedSpans = { ...data.spans, synthesisDisposition: 'limitation' as const };

    fails(() => parseWebFinalCandidatePruning(decoded, review.context, limitedSpans, false, () => false));

    assert.equal(parseWebFinalCandidatePruning(decoded, review.context, limitedSpans, true, () => true).kind, 'continue');
  });

  it('never promotes schema-valid invented synthesis handles into source authority', () => {
    assert(validate(synthesis));

    const text = unwrapWebReviewOutput(JSON.stringify({ decision: synthesis }), true);

    fails(() => parseWebFinalCandidateReview(text, { evidence: [], searches: [], sources: [], unobservedUrls: [] }, false, () => false));
  });
});
