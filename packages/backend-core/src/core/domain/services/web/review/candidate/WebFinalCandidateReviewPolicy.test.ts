import assert from 'node:assert/strict';
import type { WebFinalCandidateReview } from '../../../../ports/services/WebRetrievalService.js';
import type { WebCapture } from '../../../../models/web/WebCapture.js';
import type { ToolInvocation } from '../../../../models/tools/ToolInvocation.js';
import { parseWebFinalCandidateReview, parseWebFinalCandidateReviewForRevision, parseWebFinalCandidatePruning, webFinalCandidateDecision, webFinalCandidateReviewData, webFinalCandidatePruningData, WEB_FINAL_CANDIDATE_REVIEW_INSTRUCTIONS,
  WEB_FINAL_CANDIDATE_PRUNING_INSTRUCTIONS, webFinalCandidatePruningInstructions } from './WebFinalCandidateReviewPolicy.js';
import { createAIExecutionFailure } from '../../../../errors/AIExecutionFailure.js';
import { buildWebFinalCandidateContext } from './WebFinalCandidateContextPolicy.js';
import { captureWindow } from '../../retrieval/WebCapturePolicy.js';
import { buildWebAnswerEvidence } from '../../evidence/WebAnswerEvidencePolicy.js';
import { unwrapWebReviewOutput } from '../WebReviewOutputSchema.js';

const url = 'https://example.org/observed';
const context: WebFinalCandidateReview = { unobservedUrls: [], managedUrls: [url, 'https://example.org/unshown'], evidence: [
  { sourceRef: 'page', url, observedKind: 'extracted_page', content: 'Exact shown text.' },
], searches: [{ invocationId: 'search', arguments: { query: 'Original query', language: 'de', includeDomains: ['example.org'],
  maxResults: 3, startDate: '2026-10-01' }, resultCount: 0 }], sources: [
  { sourceRef: 'page', observedKind: 'extracted_page', links: [{ id: 'link-1', url: 'https://example.org/target', text: 'Target page' }] },
] };
const parse = (value: unknown, allowed = true, permits = (_tool: string) => true, data = context) => parseWebFinalCandidateReview(JSON.stringify(value), data, allowed, permits);
const continuation = (plan: unknown) => ({ kind: 'continue', plan });
const fails = (run: () => unknown) => assert.throws(run, { code: 'web_citation_unverified' });

function assessedFinal(audit: ReturnType<typeof webFinalCandidatePruningData>, blocks: { draftSpanId: string; evidenceSpanId: string }[]) {
  return { kind: 'final', blocks, assessment: {
      claims: audit.spans.draftSpans.map(span => {
        const block = blocks.find(item => item.draftSpanId === span.id);

        return { draftSpanId: span.id, evidenceSpanId: block?.evidenceSpanId ?? null,
          publication: null, support: block ? 'supported' : 'not_shown', basis: { asserted: 'The fixture proposition.', shown: 'The selected fixture text is shown.' } };
      }),
      requests: audit.spans.requestSpans.map(span => ({ requestSpanId: span.id, status: 'addressed',
        draftSpanIds: blocks.map(block => block.draftSpanId), basis: 'The selected fixture answers the request.' })),
    } };
}

describe('Web terminal adequacy decisions', () => {
  it('enforces verbatim multilingual and source-cited blockquotes through final pruning', () => {
    const exact = 'La méthode crée un nouveau tableau pour chaque élément de la collection. Elle préserve le tableau original.';
    const changed = exact.replace('nouveau', 'autre');
    const view = { ...context, evidence: [{ ...context.evidence[0], content: exact }] };

    for (const wrap of [(text: string) => `« ${text} »`, (text: string) => `> ${text}\n>\n> [Source](${url}).`,
      (text: string) => `> ${text.replace('. Elle', '.\n>\n> Elle')}\n>\n> [Source](${url})`,
      (text: string) => `> “${text.replace('. Elle', '.\n>\n> Elle')}”\n>\n> [Source](${url})`,
      (text: string) => `> “${text.replace('. Elle', '.”\n>\n> “Elle')}”\n>\n> Source: [Source](${url})`,
      (text: string) => `> ${text}\n>\n> ([Source](${url}))`]) {
      for (const [text, valid] of [[exact, true], [changed, false]] as const) {
        const data = webFinalCandidateReviewData(view, [], '', true);
        const audit = webFinalCandidatePruningData(data.payload, wrap(text));
        const decision = assessedFinal(audit, audit.spans.draftSpans.map(span => ({ draftSpanId: span.id, evidenceSpanId: 'e1' })));
        const parseAudit = (allowed: boolean) => parseWebFinalCandidatePruning(JSON.stringify(decision), data.context, audit.spans, allowed, () => true);

        if (valid) assert.equal(parseAudit(false).kind, 'final');
        else {
          fails(() => parseAudit(false));
          const feedback = parseAudit(true);

          assert(feedback.kind === 'continue' && feedback.correction === 'unobserved_quote');
        }
      }
    }
  });

  it('preserves complete exact German quotations through final pruning', () => {
    const exact = 'Die Methode erstellt für jedes Element der Sammlung einen neuen Wert. Die ursprüngliche Sammlung bleibt dabei unverändert.';
    const view = { ...context, evidence: [{ ...context.evidence[0], content: exact }] };

    for (const closing of ['“', '”']) {
      for (const text of [exact, exact.replace('unverändert', 'verändert')]) {
        const data = webFinalCandidateReviewData(view, [], '', true);
        const audit = webFinalCandidatePruningData(data.payload, `„${text}${closing} [Source](${url})`);
        const decision = assessedFinal(audit, audit.spans.draftSpans.map(span => ({ draftSpanId: span.id, evidenceSpanId: 'e1' })));
        const parseAudit = (allowed: boolean) => parseWebFinalCandidatePruning(JSON.stringify(decision), data.context, audit.spans, allowed, () => true);

        if (text === exact) assert.equal(parseAudit(false).kind, 'final');
        else {
          fails(() => parseAudit(false));

          const feedback = parseAudit(true);

          assert(feedback.kind === 'continue' && feedback.correction === 'unobserved_quote');
        }
      }
    }
  });

  it('cannot publish altered blockquote link-label words despite a supported model assessment', () => {
    const exact = 'The map() method creates a new array by applying a callback to every item.';
    const view = { ...context, evidence: [{ ...context.evidence[0], content: exact }] };

    for (const text of [exact, exact.replace('every item', 'each item without changing the original collection')]) {
      for (const draft of [`> [${text}](${url})`, `> ${text.replace('map()', `[map()](${url})`)}`,
        `> ${text.replace(/every item|each item without changing the original collection/, match => `[${match}][ref]`)}\n\n[ref]: ${url}`]) {
        const data = webFinalCandidateReviewData(view, [], '', true);
        const audit = webFinalCandidatePruningData(data.payload, draft);
        const decision = assessedFinal(audit, audit.spans.draftSpans.map(span => ({ draftSpanId: span.id, evidenceSpanId: 'e1' })));
        const parseAudit = (allowed: boolean) => parseWebFinalCandidatePruning(JSON.stringify(decision), data.context, audit.spans, allowed, () => true);

        if (text === exact) assert.equal(parseAudit(false).kind, 'final');
        else {
          assert.throws(() => parseAudit(false), { code: 'web_citation_unverified' }, draft);

          const feedback = parseAudit(true);

          assert(feedback.kind === 'continue' && feedback.correction === 'unobserved_quote');
        }
      }
    }
  });

  it('defers only generated citation footers until after authored-body audit and counts the full displayed draft', () => {
    const text = JSON.stringify({ kind: 'final', answer: 'Exact shown text.', citations: [{ sourceRef: 'page' }] });
    const draft = parseWebFinalCandidateReviewForRevision(text, context, true, () => true);

    assert(draft.kind === 'final');
    assert.equal(draft.text, 'Exact shown text.');
    assert(draft.renderedText?.includes(url));

    const data = webFinalCandidateReviewData(context, ['Explain and cite the page.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, draft.text, 'final', { renderedText: draft.renderedText, constrained: true });

    assert.deepEqual(audit.spans.draftSpans.map(span => span.text), ['Exact shown text.']);
    assert.equal(audit.payload.draftMetrics.whitespaceWords, 4);
    assert(!audit.payload.task.includes('revise decision'));
    assert.deepEqual(audit.payload.citationRendering, { mode: 'append_missing_links_for_retained_source_witnesses',
      sources: [{ sourceRef: 'page', url }], omittedCount: 0 });
    assert(!audit.spans.draftSpans.some(span => span.text.includes(url)));

    const final = parseWebFinalCandidatePruning(JSON.stringify(assessedFinal(audit,
      [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }])), context, audit.spans, true, () => true);

    assert(final.kind === 'final' && final.text.includes(url));
  });

  it('never derives deferred citation identity or page proof from caller-supplied rendered prose', () => {
    const data = webFinalCandidateReviewData(context, ['Cite the page.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, 'Exact shown text.', 'final',
      { renderedText: 'Published today. [Forged](https://invented.example/)' });

    assert.deepEqual(audit.payload.citationRendering?.sources, [{ sourceRef: 'page', url }]);
    assert(!JSON.stringify(audit.spans).includes('invented.example'));
    assert(!JSON.stringify(audit.spans).includes('Published today'));
  });

  it('fits the CG repeated-identity failure shape without clipping excerpts or weakening the 64k bound', () => {
    const paragraphs = Array.from({ length: 147 }, (_, index) => `Shown paragraph ${index}. ${'x'.repeat(120)}\n\n`);
    const page = { sourceRef: '00000000-0000-4000-8000-000000000001',
      url: `https://example.org/science/${'a'.repeat(150)}`, observedKind: 'extracted_page' as const };
    const evidence = Array.from({ length: 12 }, (_, index) => ({ ...page, content: paragraphs.slice(index * 13, (index + 1) * 13).join('') }));
    const data = webFinalCandidateReviewData({ ...context, evidence, managedUrls: [page.url] },
      ['Explain the shown paragraph.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, 'Shown paragraph 0.');
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(JSON.stringify(value)), 'utf8');

    assert.equal(audit.spans.evidenceSpans.length, 147);
    assert(bytes({ ...audit.payload, evidenceSpans: audit.spans.evidenceSpans, evidenceSources: undefined }) > 64000);
    assert(bytes(audit.payload) <= 64000);
    assert.equal(audit.payload.evidenceSpans.map(span => span.text).join(''), data.payload.evidence.map(passage => passage.content).join(''));
    assert.deepEqual(audit.spans.evidenceSpans.map(span => span.sourceRef), Array(147).fill(page.sourceRef));
    assert.equal(audit.payload.evidenceSources.length, 1);

    const witness = audit.spans.evidenceSpans.find(span => span.text.startsWith('Shown paragraph 0.'))!;
    const selected = assessedFinal(audit, [{ draftSpanId: 'd1', evidenceSpanId: witness.id }]);

    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(selected), data.context, audit.spans, false, () => false).kind, 'final');
    fails(() => parseWebFinalCandidatePruning(JSON.stringify({ ...selected,
      blocks: [{ draftSpanId: 'd1', evidenceSpanId: audit.payload.evidenceSources[0].sourceKey }] }), data.context, audit.spans, false, () => false));
  });

  it('recovers an empty final selection only with a complete validated assessment and existing continuation authority', () => {
    const data = webFinalCandidateReviewData(context, ['Explain the page.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, 'The output always has the same length.');
    const value = assessedFinal(audit, []);

    value.assessment.requests[0] = { ...value.assessment.requests[0], status: 'unresolved', draftSpanIds: [] };

    const parseValue = (body: unknown, allowed = true, permitted = true) => parseWebFinalCandidatePruning(
      JSON.stringify(body), context, audit.spans, allowed, () => permitted);
    const result = parseValue(value);

    assert(result.kind === 'continue' && result.revisionContext?.items.some(item => item.kind === 'claim'));
    assert(!('text' in result));
    fails(() => parseValue(value, false));
    fails(() => parseValue(value, true, false));
    fails(() => parseValue({ ...value, assessment: { ...value.assessment, claims: [] } }));
    fails(() => parseValue({ ...value, assessment: { ...value.assessment,
        claims: [{ ...value.assessment.claims[0], draftSpanId: 'forged' }] } }));
  });

  it('returns bounded witness feedback for the BY citationless limitation without making that prose publishable', () => {
    const value = { kind: 'limitation', answer: 'The supplied page window does not establish original publication.', citations: [] };
    const text = JSON.stringify(value);

    fails(() => parseWebFinalCandidateReview(text, context, true, () => true));

    const feedback = parseWebFinalCandidateReviewForRevision(text, context, true, () => true);

    assert.equal(feedback.kind, 'continue');
    assert(!('text' in feedback));
    assert(!JSON.stringify(feedback).includes(value.answer));
    fails(() => parseWebFinalCandidateReviewForRevision(text, context, false, () => true));
    fails(() => parseWebFinalCandidateReviewForRevision(text, context, true, () => false));

    assert.equal(parseWebFinalCandidateReviewForRevision(JSON.stringify({ ...value, kind: 'final' }), context, true, () => true).kind, 'continue');
    fails(() => parseWebFinalCandidateReviewForRevision(JSON.stringify({ ...value, extra: true }), context, true, () => true));
    fails(() => parseWebFinalCandidateReviewForRevision(JSON.stringify({ ...value, answer: `${value.answer} [Unread](https://example.org/unshown)` }), context, true, () => true));
  });

  it('returns combined BY witness and source-alignment feedback only within the existing allowance', () => {
    const other = 'https://example.org/other-read';
    const view = { ...context, managedUrls: [...context.managedUrls!, other], evidence: [...context.evidence,
      { sourceRef: 'other-page', url: other, content: 'Actually shown article passage.', observedKind: 'extracted_page' as const }] };
    const data = webFinalCandidateReviewData(view, ['Verify publication.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, `The publication date is unverified.\n\n[Article](<${other}>)`, 'limitation');
    const value = { ...assessedFinal(audit, []), kind: 'limitation', stop: { reason: 'scope_or_limit', detail: 'No date verified.' },
      blocks: [{ draftSpanId: 'd1', evidenceSpanId: null }, { draftSpanId: 'd2', evidenceSpanId: 'e1' }], assessment: {
        claims: audit.spans.draftSpans.map((span, index) => ({ draftSpanId: span.id, evidenceSpanId: index ? 'e1' : null,
          support: 'supported', publication: null, basis: { assertedSpanId: span.id, note: 'Known BY-style limitation selection.' } })),
        requests: audit.spans.requestSpans.map(span => ({ requestSpanId: span.id, status: 'limited', draftSpanIds: ['d1'], basis: 'Publication was not verified.' })),
      } };
    const evaluate = (allowed = true, permits = (_tool: string) => true) => parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, allowed, permits);
    const feedback = evaluate();

    assert(feedback.kind === 'continue');
    assert(feedback.instruction.includes('no selected evidence witness'));
    assert(feedback.instruction.includes('separate source-bound points'));
    assert(!('text' in feedback));
    fails(() => evaluate(false));
    fails(() => evaluate(true, () => false));
  });

  it('does not let the BS audit relabel a positive synthesis as an unexpressed limitation', () => {
    const draft = 'On October 23, 2026, NPR published a technology news article.';
    const data = webFinalCandidateReviewData(context, ['Find an article and verify original publication.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, draft, 'final');
    const selected = assessedFinal(audit, [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }]);
    const limited = { ...selected, kind: 'limitation', stop: { reason: 'scope_or_limit', detail: 'The publication date was not verified.' },
      assessment: { ...selected.assessment, requests: selected.assessment.requests.map(row => ({ ...row, status: 'limited' })) } };
    const evaluate = (value: unknown = limited, allowed = true, permits = (_name: string) => true) =>
      parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, allowed, permits);
    const feedback = evaluate();

    assert(feedback.kind === 'continue');
    assert.equal(feedback.revisionReason, 'missing_limitation');
    assert(!('text' in feedback));
    assert(!JSON.stringify(feedback).includes(draft));
    fails(() => evaluate(limited, false));
    fails(() => evaluate(limited, true, () => false));
    fails(() => evaluate({ ...limited, assessment: { ...limited.assessment, claims: [
          ...limited.assessment.claims, { ...limited.assessment.claims[0], draftSpanId: 'forged' },
        ] } }));

    const honest = webFinalCandidatePruningData(data.payload, 'The original publication date is unverified.', 'limitation');

    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(limited), data.context, honest.spans, false, () => false).kind, 'final');
    assert.equal(evaluate(selected, false, () => false).kind, 'final');

    const wrongDirection = webFinalCandidatePruningData(data.payload, draft, 'limitation');

    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(selected), data.context, wrongDirection.spans, true, () => true).kind, 'continue');
  });

  it('carries the specific missing-publication reason privately alongside independent quotation guidance', () => {
    const feedback = auditFeedback({ kind: 'revise', reason: 'publication_unverified' });

    assert(feedback.kind === 'continue');
    assert.equal(feedback.revisionReason, 'publication_unverified');

    const next = webFinalCandidateReviewData(context, ['Verify publication.'], '', true, { correction: 'unobserved_quote', revisionReason: feedback.revisionReason });

    for (const payload of [next.payload, webFinalCandidatePruningData(next.payload, 'Exact shown text.').payload]) {
      assert.equal(payload.revisionReason, 'publication_unverified');
      assert.equal(payload.revisionGuidance, 'quotation_integrity');
    }

    assert(!('text' in feedback));
    assert(!('plan' in feedback));

    for (const reason of [['publication_unverified'], 'publication_unverified!', null]) {
      fails(() => auditFeedback({ kind: 'revise', reason }));
    }

    fails(() => auditFeedback({ kind: 'revise', reason: 'publication_unverified' }, false));
    fails(() => auditFeedback({ kind: 'revise', reason: 'publication_unverified' }, true, () => false));
  });

  it('emits the publication-specific reason for a pinned objective with no retained literal witness', () => {
    const data = webFinalCandidateReviewData(context, ['Verify original publication.'], '', true);
    const requirements = data.requestSpans.map(span => ({ ...span, role: 'article_publication' as const }));
    const audit = webFinalCandidatePruningData({ ...data.payload, requestEvidenceRequirements: requirements },
      'NPR published the report on October 23, 2026.');
    const value = assessedFinal(audit, [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }]);
    const feedback = parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, true, () => true);

    assert(feedback.kind === 'continue');
    assert.equal(feedback.revisionReason, 'publication_unverified');
    assert(!('text' in feedback));
    fails(() => parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, false, () => true));
    fails(() => parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, true, () => false));
  });

  it('repairs CJ limitation accounting without treating a reported gap as verified publication', () => {
    const request = 'Verify original publication. If it cannot be verified, say so.';
    const data = webFinalCandidateReviewData(context, [request], '', true);
    const requirements = data.requestSpans.map(span => ({ ...span, role: 'article_publication' as const }));
    const audit = webFinalCandidatePruningData({ ...data.payload, requestEvidenceRequirements: requirements },
      'The shown article window does not verify original publication.', 'limitation');
    const selected = assessedFinal(audit, [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }]);
    const value = { ...selected, kind: 'limitation', stop: { reason: 'no_useful_path', detail: 'Shown publication metadata is missing.' } };
    const evaluate = (input: unknown = value, allowed = true, permits = (_name: string) => true) =>
      parseWebFinalCandidatePruning(JSON.stringify(input), data.context, audit.spans, allowed, permits);
    const feedback = evaluate();

    assert(feedback.kind === 'continue');
    assert.equal(feedback.revisionReason, 'publication_unverified');
    assert(feedback.instruction.includes('limited with the actual retained limitation draft spans'));
    assert.deepEqual(feedback.revisionContext?.items.map(item => item.text), data.requestSpans.map(span => span.text));
    assert(feedback.revisionContext?.items.every(item => item.kind === 'request' && item.issue === 'publication_unverified'));
    assert(!('text' in feedback));
    fails(() => evaluate(value, false));
    fails(() => evaluate(value, true, () => false));

    const corrected = { ...value, assessment: { ...value.assessment,
        requests: value.assessment.requests.map(row => ({ ...row, status: 'limited' })) } };
    const accepted = evaluate(corrected, false, () => false);

    assert(accepted.kind === 'final');
    assert(accepted.text.startsWith('The shown article window does not verify original publication.'));
    fails(() => evaluate({ ...value, assessment: { ...value.assessment,
        requests: [...value.assessment.requests, { ...value.assessment.requests[0], requestSpanId: 'forged' }] } }));
  });

  it('allows private-only native feedback for a shown managed URL lacking a first-pass witness, never a public answer', () => {
    const other = 'https://example.org/other-shown';
    const view = { ...context, managedUrls: [...context.managedUrls!, other], evidence: [...context.evidence,
      { sourceRef: 'other-page', url: other, content: 'Other actually shown page.', observedKind: 'extracted_page' as const }] };
    const value = { kind: 'final', answer: `<${other}> Read [page](<${url}>).`, citations: [{ sourceRef: 'page' }] };
    const text = JSON.stringify(value);

    fails(() => parseWebFinalCandidateReview(text, view, true, () => true));

    const decision = parseWebFinalCandidateReviewForRevision(text, view, true, () => true);

    assert.equal(decision.kind, 'continue');
    assert.deepEqual(Object.keys(decision).sort(), ['instruction', 'kind']);
    assert(decision.kind === 'continue' && decision.instruction.includes('no selected citation witness'));
    assert(!JSON.stringify(decision).includes(other));
    assert(!JSON.stringify(decision).includes(value.answer));
    fails(() => parseWebFinalCandidateReviewForRevision(text, view, false, () => true));
    fails(() => parseWebFinalCandidateReviewForRevision(text, view, true, () => false));

    for (const kind of ['final', 'limitation']) {
      const correct = JSON.stringify({ ...value, kind, citations: [...value.citations, { sourceRef: 'other-page' }] });

      assert.deepEqual(parseWebFinalCandidateReviewForRevision(correct, view, false, () => false),
        parseWebFinalCandidateReview(correct, view, false, () => false));
    }
  });

  it('repairs the CC empty final witness inventory privately within the original allowance only', () => {
    const text = JSON.stringify({ kind: 'final', answer: 'The page describes the method.', citations: [] });
    const before = JSON.stringify(context);
    const decision = parseWebFinalCandidateReviewForRevision(text, context, true, () => true);

    assert.equal(decision.kind, 'continue');
    assert(!('text' in decision));
    assert(!('renderedText' in decision));
    assert.equal(JSON.stringify(context), before);
    fails(() => parseWebFinalCandidateReview(text, context, true, () => true));
    fails(() => parseWebFinalCandidateReviewForRevision(text, context, false, () => true));
    fails(() => parseWebFinalCandidateReviewForRevision(text, context, true, () => false));
    fails(() => parseWebFinalCandidateReviewForRevision(text, { ...context, evidence: [] }, true, () => true));

    const unshown = { ...context, managedUrls: [...context.managedUrls!, 'https://example.org/unshown'] };

    fails(() => parseWebFinalCandidateReviewForRevision(JSON.stringify({ kind: 'final',
      answer: '[Unshown](https://example.org/unshown)', citations: [] }), unshown, true, () => true));
  });

  it('keeps malformed first-pass output, late unknown witnesses and unshown managed targets fail-closed', () => {
    const other = 'https://example.org/other-shown';
    const view = { ...context, managedUrls: [...context.managedUrls!, other], evidence: [...context.evidence,
      { sourceRef: 'other-page', url: other, content: 'Other actually shown page.', observedKind: 'extracted_page' as const }] };
    const value = { kind: 'final', answer: `<${other}> Read [page](<${url}>).`, citations: [{ sourceRef: 'page' }] };

    for (const candidate of [{ ...value, extra: true }, { ...value, kind: ['final'] }, { ...value, answer: 'x'.repeat(32001) },
    { ...value, citations: [...value.citations, { sourceRef: 'unknown' }] },
    { ...value, answer: `${value.answer} [Unshown](https://example.org/unshown)` }]) {
      fails(() => parseWebFinalCandidateReviewForRevision(JSON.stringify(candidate), view, true, () => true));
    }

    const limitation = JSON.stringify({ kind: 'limitation', answer: 'No shown evidence is available.', citations: [] });
    const empty = { ...context, evidence: [] };

    assert.deepEqual(parseWebFinalCandidateReviewForRevision(limitation, empty, true, () => true),
      parseWebFinalCandidateReview(limitation, empty, true, () => true));

    const plan = JSON.stringify(continuation({ kind: 'find', sourceRef: 'page', text: 'Exact' }));

    assert.deepEqual(parseWebFinalCandidateReviewForRevision(plan, context, true, () => true),
      parseWebFinalCandidateReview(plan, context, true, () => true));
  });

  it('requests a bounded new synthesis for the BA known cross-source block without publishing or expanding witnesses', () => {
    const other = 'https://example.org/other-read';
    const view = { ...context, managedUrls: [...context.managedUrls!, other], evidence: [...context.evidence,
      { sourceRef: 'other-page', url: other, observedKind: 'extracted_page' as const, content: 'Other actual shown text.' }] };
    const data = webFinalCandidateReviewData(view, ['Explain both pages and cite their actual URLs.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, `Starting page: <${other}>. The [read page](<${url}>) describes the requested method.`);
    const blocks = audit.spans.draftSpans.map(span => ({ draftSpanId: span.id, evidenceSpanId: 'e1' }));
    const value = assessedFinal(audit, blocks);
    const evaluate = (allowed = true, permits = (_name: string) => true) => parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, allowed, permits);
    const decision = evaluate();

    assert.equal(decision.kind, 'continue');
    assert(!('text' in decision));
    assert(!('plan' in decision));
    assert(!JSON.stringify(decision).includes(other));
    assert(decision.kind === 'continue' && decision.instruction.includes('separate source-bound points'));
    fails(() => evaluate(false));
    fails(() => evaluate(true, () => false));

    const corrected = webFinalCandidatePruningData(data.payload, `Starting page: <${other}>\n\nThe [read page](<${url}>) describes the requested method.`);
    const fixed = assessedFinal(corrected, [{ draftSpanId: 'd1', evidenceSpanId: 'e2' }, { draftSpanId: 'd2', evidenceSpanId: 'e1' }]);

    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(fixed), data.context, corrected.spans, false, () => false).kind, 'final');
  });

  it('keeps quotation correction priority for a known cross-source selection and validates later forged assessment rows', () => {
    const other = 'https://example.org/other-read';
    const quote = 'Published October 22, 2026 at 8:00 AM EDT';
    const view = { ...context, managedUrls: [...context.managedUrls!, other], evidence: [
        { ...context.evidence[0], content: quote },
        { sourceRef: 'other-page', url: other, observedKind: 'extracted_page' as const, content: 'Other actual shown text.' }] };
    const data = webFinalCandidateReviewData(view, ['Explain the publication header.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, `"Published October 22, 2026, at 8:00 AM EDT" [Other](<${other}>)`);
    const value = assessedFinal(audit, [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }]);
    const decision = parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, true, () => true);

    assert.equal(decision.kind, 'continue');
    assert(decision.kind === 'continue' && decision.correction === 'unobserved_quote');
    assert(decision.kind === 'continue' && decision.instruction.includes('separate source-bound points'));
    assert(!JSON.stringify(decision).includes(quote));

    const malformed = { ...value, assessment: { ...value.assessment, claims: [...value.assessment.claims,
        { ...value.assessment.claims[0], draftSpanId: 'forged' }] } };

    fails(() => parseWebFinalCandidatePruning(JSON.stringify(malformed), data.context, audit.spans, true, () => true));
  });

  it('recovers the AY native kept canonical citation with an explicit missing witness only within original allowance', () => {
    const data = webFinalCandidateReviewData(context, ['Explain the page and cite it.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, `Exact shown text.\n\n[example.org](<${url}>)`);
    const blocks = audit.spans.draftSpans.map((span, index) => ({ draftSpanId: span.id, evidenceSpanId: index ? null : 'e1' }));
    const value = { kind: 'final', blocks, assessment: {
        claims: blocks.map(block => ({ ...block, publication: null, support: 'supported', basis: { assertedSpanId: block.draftSpanId, note: 'Actual AY-style retained source citation.' } })),
        requests: audit.spans.requestSpans.map(span => ({ requestSpanId: span.id, status: 'addressed', draftSpanIds: blocks.map(block => block.draftSpanId), basis: 'The selected answer includes the source.' })),
      } };
    const native = { kind: 'answer', stop: null, assessment: {
        claims: Object.fromEntries(value.assessment.claims.map(row => [row.draftSpanId,
        { keep: true, evidenceSpanId: row.evidenceSpanId, publication: null, support: row.support, basis: { note: row.basis.note } }])),
        requests: Object.fromEntries(value.assessment.requests.map(({ requestSpanId, ...row }) => [requestSpanId, row])),
      } };
    const text = unwrapWebReviewOutput(JSON.stringify({ decision: native }), true, {
      draftSpanIds: audit.spans.draftSpans.map(span => span.id), evidenceSpanIds: audit.spans.evidenceSpans.map(span => span.id),
      requestSpanIds: audit.spans.requestSpans.map(span => span.id),
    });
    const decision = parseWebFinalCandidatePruning(text, data.context, audit.spans, true, () => true);

    assert.equal(decision.kind, 'continue');
    assert(!('text' in decision));
    assert(!('plan' in decision));
    assert(!JSON.stringify(decision).includes('AY-style'));
    assert(decision.kind === 'continue' && decision.instruction.includes('no selected evidence witness'));
    fails(() => parseWebFinalCandidatePruning(text, data.context, audit.spans, false, () => true));
    fails(() => parseWebFinalCandidatePruning(text, data.context, audit.spans, true, () => false));
  });

  it('preserves bounded recorded navigation context in both private phases without promoting it to evidence', () => {
    const readHistory = { reads: [{ invocationId: 'follow', tool: 'web_follow_link' as const, sourceRef: 'page', url,
        startLine: 1, endLine: 3, origin: { kind: 'link' as const, sourceRef: 'parent', linkId: 'link-1' } }], omittedCount: 2 };
    const review = webFinalCandidateReviewData({ ...context, readHistory }, ['Start research at the parent page.'], 'Draft.', true);
    const audit = webFinalCandidatePruningData(review.payload, 'Draft.');

    assert.deepEqual(review.payload.readHistory, { planningOnly: true, ...readHistory });
    assert.deepEqual(audit.payload.readHistory, review.payload.readHistory);
    assert.deepEqual(JSON.parse(JSON.stringify(review.context.evidence)), context.evidence);
    assert(audit.spans.evidenceSpans.every(span => !span.text.includes('link-1')));
  });

  it('repairs only bounded JSON syntax from a completed private response without trusting its text or plan', () => {
    const text = '```json\n{"kind":"continue","plan":{"kind":"open","sourceRef":"PRIVATE_FORGED_HANDLE"}}\n```\n**Reason:** PRIVATE_UNTRUSTED_TEXT';
    const evaluate = (allowed = true, permits = (_name: string) => true, complete = true) => webFinalCandidateDecision(
      () => parseWebFinalCandidateReview(text, context, allowed, permits), text, allowed, permits, false, complete);
    const decision = evaluate();

    assert.equal(decision.kind, 'continue');
    assert.equal(decision.kind === 'continue' && decision.correction, 'protocol_format');
    assert(!JSON.stringify(decision).includes('PRIVATE_'));
    assert(!('plan' in decision));
    fails(() => evaluate(false));
    fails(() => evaluate(true, () => false));
    fails(() => evaluate(true, () => true, false));

    for (const invalid of ['', ' ', 'x'.repeat(48_001), 'null', '[]', '{"kind":"final","forged":true}']) {
      fails(() => webFinalCandidateDecision(() => parseWebFinalCandidateReview(invalid, context, true, () => true),
        invalid, true, () => true, true, true));
    }

    const duplicate = '{"kind":"final","kind":"continue","plan":{"kind":"open","sourceRef":"page"}}';

    fails(() => webFinalCandidateDecision(() => parseWebFinalCandidateReview(duplicate, context, true, () => true),
      duplicate, true, () => true, false, true));

    for (const code of ['operation_cancelled', 'provider_timeout', 'llm_response_incomplete'] as const) {
      assert.throws(() => webFinalCandidateDecision(() => { throw createAIExecutionFailure(code); },
        text, true, () => true, true, true), { code });
    }

    const corrected = webFinalCandidateReviewData(context, ['Explain the page.'], '', true, { correction: 'protocol_format' });

    assert.equal(corrected.payload.revisionGuidance, 'strict_json');
    assert.equal(webFinalCandidatePruningData(corrected.payload, 'Exact shown text.').payload.revisionGuidance, 'strict_json');
    fails(() => parse({ kind: 'continue', plan: { kind: 'open', sourceRef: 'page' }, correction: 'protocol_format' }));
  });

  it('asks for explicit claim-versus-passage comparison instead of a topic-only support verdict', () => {
    for (const rule of ['basis.asserted', 'basis.shown', 'exclusive, universal or qualified', 'proper-name expansion',
      'Only demonstration use is permitted', 'without an exclusive-use restriction']) {
      assert(WEB_FINAL_CANDIDATE_PRUNING_INSTRUCTIONS.includes(rule), rule);
    }

    const native = webFinalCandidatePruningInstructions(true);

    for (const rule of ['basis.note', 'FULL original draftSpan.text', 'standalone canonical [hostname](<url>)',
      'evidenceSpan.url metadata', 'cannot witness factual prose or arbitrary link labels']) assert(native.includes(rule), rule);

    assert(!native.includes('basis.shownQuote'));
  });

  it('projects displayed full-draft word diagnostics for retained AJ repeat3 without inferring a limit or authority', () => {
    const link = '(https://www.wlrn.org/science-technology/2026-10-22/palm-beach-county-bets-on-quantum-computing)';
    const draft = 'WLRN Public Media published the science and technology article "Palm Beach County bets on quantum computing" by Carolyn DiPaolo of Stet News ([WLRN]' + link + ').\n\n'
      + 'The article\'s publication date is verified in the page byline metadata as "Published October 22, 2026 at 8:00 AM EDT" ([WLRN]' + link + ').\n\n'
      + 'The article reports that local leaders are encouraging quantum computing companies and customers to come to Palm Beach County. '
      + 'Florida offered D-Wave $5.3 million in grants and $1.3 million in tax credits, while Boca Raton contributed $500,000 in exchange for a pledge to create 100 jobs over the next five years. '
      + 'Additionally, Florida Atlantic University signed an agreement to purchase and install a $20 million D-Wave quantum annealer at its Boca Raton campus, and Palm Beach State College is developing a quantum incubator and job training program supported by $7 million in state and federal grants ([WLRN]' + link + ').\n\n'
      + "Separately from the October 22, 2026 publication date, referenced event timeframes include last year's Quantum Beach conference, D-Wave's anticipated headquarters establishment in December or January, FAU expecting its computer this year, and Palm Beach State College planning a certification launch in spring 2027 ([WLRN]" + link + ').';
    const data = webFinalCandidateReviewData(context, ['Answer in under 180 words.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, draft);

    assert.deepEqual(audit.payload.draftMetrics, { whitespaceWords: 185, unicodeWords: 189 });
    assert(!('draftMetrics' in data.payload));
    assert(!('draftMetrics' in audit.spans));
    assert(!('wordLimit' in audit.payload));
    assert.equal(audit.spans.draftSpans.map(span => span.text).join(''), draft);
    assert.equal(audit.spans.evidenceSpans[0].text, context.evidence[0].content);
    assert.equal(audit.payload.continuationAllowed, true);
  });

  const quoteAudit = (quoted = 'Published October 22, 2026, at 8:00 AM EDT', extra = '') => {
    const view = { ...context, evidence: [{ ...context.evidence[0], content: 'Published\u00a0October 22, 2026 at 8:00 AM EDT' }] };
    const data = webFinalCandidateReviewData(view, ['Verify original publication.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, `The page header states "${quoted}".${extra}`);
    const value = assessedFinal(audit, audit.spans.draftSpans.map(span => ({ draftSpanId: span.id, evidenceSpanId: 'e1' })));
    const parseAudit = (body: unknown = value, allowed = true, permits = (_tool: string) => true) =>
      parseWebFinalCandidatePruning(JSON.stringify(body), data.context, audit.spans, allowed, permits);

    return { value, parseAudit };
  };

  it('returns bounded native revision for publication quotes with an added internal comma or changed case', () => {
    for (const quote of ['Published October 22, 2026, at 8:00 AM EDT', 'published October 22, 2026 at 8:00 AM EDT']) {
      const fixture = quoteAudit(quote);
      const decision = fixture.parseAudit();

      assert.equal(decision.kind, 'continue');

      if (decision.kind !== 'continue') assert.fail('The quote-only recovery must return to the native loop.');

      assert.equal(decision.correction, 'unobserved_quote');
      assert(decision.instruction.includes('verbatim quotation check failed'));
      assert(!('correction' in auditFeedback({ kind: 'revise', reason: 'unsupported_claim' })));
      assert(!JSON.stringify(decision).includes(quote));
      fails(() => fixture.parseAudit(fixture.value, false));
      fails(() => fixture.parseAudit(fixture.value, true, () => false));
    }
  });

  it('preserves quotation correction when a changed disposition also requires a new limitation formulation', () => {
    const fixture = quoteAudit();
    const limited = { ...fixture.value, kind: 'limitation', stop: { reason: 'no_useful_path', detail: 'Evidence is incomplete.' },
      assessment: { ...fixture.value.assessment, requests: fixture.value.assessment.requests.map(row => ({ ...row, status: 'limited' })) } };
    const feedback = fixture.parseAudit(limited);

    assert(feedback.kind === 'continue');
    assert.equal(feedback.correction, 'unobserved_quote');
    assert.equal(feedback.revisionReason, 'missing_limitation');
    assert(!('text' in feedback));
    fails(() => fixture.parseAudit(limited, false));
  });

  it('carries only a trusted quotation-integrity signal into the next private projection and cannot set it from model JSON', () => {
    const normal = webFinalCandidateReviewData(context, ['Explain the page.'], 'PRIVATE_BAD_QUOTE', true);
    const corrected = webFinalCandidateReviewData(context, ['Explain the page.'], 'PRIVATE_BAD_QUOTE', true, { correction: 'unobserved_quote' });

    assert(!('revisionGuidance' in normal.payload));
    assert.equal(corrected.payload.revisionGuidance, 'quotation_integrity');
    assert(!JSON.stringify(corrected.payload).includes('PRIVATE_BAD_QUOTE'));

    const audit = webFinalCandidatePruningData(corrected.payload, 'Exact shown text.');

    assert.equal(audit.payload.revisionGuidance, 'quotation_integrity');
    assert(!('correction' in audit.payload));

    const modelContinue = { ...continuation({ kind: 'open', sourceRef: 'page' }), correction: 'unobserved_quote' };

    fails(() => parse(modelContinue));

    const text = JSON.stringify(modelContinue);
    const feedback = webFinalCandidateDecision(() => parse(modelContinue), text, true, () => true);

    assert.equal(feedback.kind, 'continue');
    assert(!('correction' in feedback));

    const fixture = quoteAudit();

    fails(() => fixture.parseAudit({ ...fixture.value, correction: 'unobserved_quote' }));
    fails(() => fixture.parseAudit({ ...fixture.value, revisionGuidance: 'quotation_integrity' }));

    const generic = parse(continuation({ kind: 'open', sourceRef: 'page' }));

    assert(!('correction' in generic));
  });

  it('preserves omitted feedback defaults and all independently supplied feedback fields', () => {
    const requests = ['Verify original publication.'];
    const normal = webFinalCandidateReviewData(context, requests, '', true);

    assert.deepEqual(webFinalCandidateReviewData(context, requests, '', true, {}), normal);

    const requestEvidenceRequirements = normal.requestSpans.map(span => ({ ...span, role: 'article_publication' as const }));
    const priorAuditFeedback = { items: [{ kind: 'claim' as const, text: 'An earlier unsupported claim.',
        support: 'not_shown' as const, truncated: false }], omittedCount: 0 };
    const feedback = { correction: 'protocol_format' as const, revisionReason: 'publication_unverified' as const,
      requestEvidenceRequirements, priorAuditFeedback };
    const snapshot = JSON.stringify(feedback);
    const reviewed = webFinalCandidateReviewData(context, requests, '', true, feedback);

    assert.equal(reviewed.payload.revisionGuidance, 'strict_json');
    assert.equal(reviewed.payload.revisionReason, 'publication_unverified');
    assert.deepEqual(reviewed.payload.requestEvidenceRequirements, requestEvidenceRequirements);
    assert.deepEqual(reviewed.payload.priorAuditFeedback, priorAuditFeedback);
    assert.equal(JSON.stringify(feedback), snapshot);
  });

  it('carries the validated BQ objective repair alongside quotation guidance into both private phases', () => {
    const feedback = auditFeedback({ kind: 'revise', reason: 'missing_objective' });

    assert(feedback.kind === 'continue');
    assert.equal(feedback.revisionReason, 'missing_objective');

    const corrected = webFinalCandidateReviewData(context, ['Explain the page and cite its exact URL.'], 'PRIVATE_FAILED_DRAFT', true,
      { correction: 'unobserved_quote', revisionReason: feedback.revisionReason });
    const audit = webFinalCandidatePruningData(corrected.payload, 'Exact shown text.');

    for (const payload of [corrected.payload, audit.payload]) {
      assert.equal(payload.revisionGuidance, 'quotation_integrity');
      assert.equal(payload.revisionReason, 'missing_objective');
      assert(!JSON.stringify(payload).includes('PRIVATE_FAILED_DRAFT'));
    }

    const normal = webFinalCandidateReviewData(context, ['Explain the page.'], '', true);

    assert(!Object.hasOwn(normal.payload, 'revisionReason'));

    const forged = { ...continuation({ kind: 'open', sourceRef: 'page' }), revisionReason: 'missing_limitation' };

    fails(() => parse(forged));

    const forgedFeedback = webFinalCandidateDecision(() => parse(forged), JSON.stringify(forged), true, () => true);

    assert(!('revisionReason' in forgedFeedback));
  });

  it('recovers a known quotation mismatch together with a missing objective after validating every selected witness', () => {
    const fixture = quoteAudit(undefined, ' Another selected sentence.');
    const value = { ...fixture.value, assessment: { ...fixture.value.assessment, requests: fixture.value.assessment.requests.map(request => ({
          ...request, status: 'unresolved', draftSpanIds: [],
        })) } };
    const decision = fixture.parseAudit(value);

    assert.equal(decision.kind, 'continue');

    if (decision.kind !== 'continue') assert.fail('The incomplete quote must return to the native loop.');

    assert.equal(decision.correction, 'unobserved_quote');
    assert(decision.instruction.includes('verbatim quotation check failed'));
    assert(decision.instruction.includes('every requested objective'));
    assert(!JSON.stringify(decision).includes('Published October'));
    assert(!('plan' in decision));
    fails(() => fixture.parseAudit(value, false));
    fails(() => fixture.parseAudit(value, true, () => false));

    const [first, later] = value.blocks;

    for (const blocks of [[first, { ...later, evidenceSpanId: 'future-evidence' }],
    [first, { ...later, draftSpanId: 'future-draft' }]]) {
      fails(() => fixture.parseAudit({ ...value, blocks }));
    }

    const borrowed = quoteAudit(undefined, ' [Other](https://example.org/unshown)');

    fails(() => borrowed.parseAudit({ ...borrowed.value, assessment: { ...borrowed.value.assessment, requests: value.assessment.requests } }));
  });

  it('never converts a quote mismatch mixed with malformed selections or source borrowing into revision', () => {
    const fixture = quoteAudit(undefined, ' Another selected sentence.');
    const [first, later] = fixture.value.blocks;

    for (const blocks of [[first, { ...later, evidenceSpanId: 'unknown' }], [first, first], [later, first]]) {
      fails(() => fixture.parseAudit({ ...fixture.value, blocks }));
    }

    const negative = fixture.parseAudit({ ...fixture.value, assessment: { ...fixture.value.assessment,
        claims: fixture.value.assessment.claims.map(claim => ({ ...claim, publication: null, support: 'broader_than_evidence' })) } });

    assert.equal(negative.kind, 'continue');
    assert.equal(negative.kind === 'continue' && negative.correction, 'unobserved_quote');
    fails(() => fixture.parseAudit({ ...fixture.value, extra: true }));

    const borrowed = quoteAudit(undefined, ' [Other](https://example.org/unshown)');

    fails(() => borrowed.parseAudit());
  });

  it('preserves actual body and year-find header diversity through evidence construction, synthesis and audit projection', () => {
    const body = 'In vitro, the absence of nicotinic acid sensitized the tested cancer cells to FK866.';
    const capture: WebCapture = { id: 'study', scope: { userId: 'u', conversationId: 'c', runId: 'r' }, toolInvocationId: 'open',
      provider: 'tavily', kind: 'extracted_page', url, observedAt: '2026-10-22T00:00:00Z', links: [],
      content: [body, '', ...Array.from({ length: 19 }, (_, index) => `Metadata ${index}: 2026`), 'Published: 22 October 2026',
        'Version of record: 22 October 2026', '', 'NEVER SHOWN'].join('\n') };
    const matches = capture.content.split('\n').flatMap((text, index) => text.includes('2026') ? [{ line: index + 1, text }] : []).slice(0, 20);
    const evidence = buildWebAnswerEvidence([capture], [{ toolInvocationId: 'open', result: captureWindow(capture, 1, 2) },
    { toolInvocationId: 'year-find', result: { sourceRef: capture.id, url, observedKind: capture.kind, matches } }], new Set([url]));
    const data = webFinalCandidateReviewData({ ...context, evidence }, ['Explain the study and verify publication.'], `[Source](${url})`, true);

    assert(data.payload.evidence.some(entry => entry.content.includes(body)));
    assert(data.payload.evidence.some(entry => entry.content.includes('Published: 22 October 2026')));
    assert(!JSON.stringify(data.payload).includes('NEVER SHOWN'));

    const audit = webFinalCandidatePruningData(data.payload, body);

    assert(audit.spans.evidenceSpans.some(span => span.text.includes(body)));
    assert(audit.spans.evidenceSpans.some(span => span.text.includes('Published: 22 October 2026')));
    assert(audit.spans.evidenceSpans.length <= 200);
  });

  it('does not confuse twelve citation sources with twelve excerpt slots or drop a later cited page', () => {
    const first = Array.from({ length: 22 }, (_, index) => ({ ...context.evidence[0], content: `First page shown fragment ${index}.` }));
    const body = { ...context.evidence[0], content: 'Previously read body. '.repeat(100) };
    const other = { ...context.evidence[0], sourceRef: 'other', url: 'https://example.org/other', content: 'Other actually shown body.' };
    const data = webFinalCandidateReviewData({ ...context, evidence: [...first, body, other] }, [], `[A](${url}) [B](${other.url})`, true);

    assert(data.context.evidence.some(entry => entry.content.includes('Previously read body.')));
    assert(data.context.evidence.some(entry => entry.sourceRef === 'other'));
    assert(data.context.evidence.length > 12 && data.context.evidence.length <= 24);
    assert.equal(data.payload.evidence, data.context.evidence);

    const audit = webFinalCandidatePruningData(data.payload, 'Previously read body.');

    assert(audit.spans.evidenceSpans.some(span => span.text.includes('Previously read body.')));
    assert(audit.spans.evidenceSpans.some(span => span.sourceRef === 'other'));
  });

  const auditFeedback = (value: unknown, allowed = true, permits = (_tool: string) => true, audit = true) => {
    const data = webFinalCandidatePruningData(webFinalCandidateReviewData(context, ['Explain the page.'], '', allowed).payload, 'Exact shown text.');
    const text = JSON.stringify(value);
    const strict = () => parseWebFinalCandidatePruning(text, context, data.spans, allowed, permits);

    fails(strict);

    return webFinalCandidateDecision(strict, text, allowed, permits, audit);
  };
  const emptyLimitation = { kind: 'limitation', blocks: [], stop: { reason: 'no_useful_path', detail: 'PRIVATE_UNVERIFIED_URL https://unshown.example.org' } };

  it('returns constant native feedback for an exact valid-stop empty audit limitation without publishing prose or granting a plan', () => {
    const decision = auditFeedback(emptyLimitation);

    assert.equal(decision.kind, 'continue');
    assert.deepEqual(Object.keys(decision).sort(), ['instruction', 'kind']);
    assert(!JSON.stringify(decision).includes('PRIVATE_UNVERIFIED_URL'));
    assert(!JSON.stringify(decision).includes('https://unshown.example.org'));
    assert(!JSON.stringify(decision).includes('Plan (JSON)'));
    assert.equal(auditFeedback({ ...emptyLimitation, stop: { reason: 'scope_or_limit', detail: 'Other private reason.' } }).kind, 'continue');
  });

  it('recovers a current-envelope empty limitation only after validating every supplied assessment record', () => {
    const data = webFinalCandidateReviewData(context, ['Explain the page.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, 'Exact shown text.');
    const value = { ...emptyLimitation, assessment: { claims: [], requests: [] } };
    const decision = (body: unknown, allowed = true, permits = (_tool: string) => true) => parseWebFinalCandidatePruning(
      JSON.stringify(body), data.context, audit.spans, allowed, permits);
    const feedback = decision(value);

    assert(feedback.kind === 'continue');
    assert.equal(feedback.revisionReason, 'missing_limitation');
    assert(!JSON.stringify(feedback).includes('PRIVATE_UNVERIFIED_URL'));
    fails(() => decision(value, false));
    fails(() => decision(value, true, () => false));

    for (const invalid of [
      { ...value, kind: 'final' },
      { kind: 'final', blocks: [], assessment: value.assessment },
      { ...value, assessment: { claims: [{ draftSpanId: 'invented', evidenceSpanId: null, publication: null, support: 'not_shown', basis: 'Private.' }], requests: [] } },
      { ...value, assessment: { claims: [], requests: [{ requestSpanId: 'r1', status: ['unresolved'], draftSpanIds: [], basis: 'Private.' }] } },
      { ...value, assessment: { ...value.assessment, extra: true } },
    ]) fails(() => decision(invalid));
  });

  it('renders an honest source-bound limitation with an empty request inventory and no continuation allowance', () => {
    const data = webFinalCandidateReviewData(context, [], '', false);
    const audit = webFinalCandidatePruningData(data.payload, 'The requested detail is unverified.', 'limitation');
    const value = { kind: 'limitation', blocks: [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }],
      stop: { reason: 'scope_or_limit', detail: 'No further permitted research remains.' }, assessment: {
        claims: [{ draftSpanId: 'd1', evidenceSpanId: 'e1', publication: null, support: 'supported', basis: {
            asserted: 'An honest limitation.', shown: 'The supplied context.' } }], requests: [],
      } };

    assert.deepEqual(parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, false, () => false),
      { kind: 'final', text: `The requested detail is unverified.\n\n[example.org](<${url}>)` });
  });

  for (const reason of ['missing_objective', 'unsupported_claim', 'missing_limitation', 'publication_unverified']) {
    it(`preserves the closed ${reason} repair reason without granting a plan or publishing prose`, () => {
      const decision = auditFeedback({ kind: 'revise', reason });

      assert.equal(decision.kind, 'continue');
      assert(decision.kind === 'continue');
      assert.equal(decision.revisionReason, reason);
      assert(decision.instruction.includes(reason));
      assert(!('text' in decision));
      assert(!('plan' in decision));
      assert(!('correction' in decision));
    });
  }

  it('keeps BQ native repair guidance compatible with note-only audit comparisons and strict visible quotations', () => {
    const shown = 'Der Rückgabewert wird als einzelnes Element im neuen Array hinzugefügt.';
    const view = { ...context, evidence: [{ ...context.evidence[0], content: shown }] };
    const data = webFinalCandidateReviewData(view, ['Erkläre map und zitiere die gelesene Methodenseite.'], '', true);
    const draft = `Jeder Rückgabewert wird zu einem Element des neuen Arrays. [example.org](<${url}>)`;
    const audit = webFinalCandidatePruningData(data.payload, draft);
    const native = { decision: { kind: 'answer', stop: null, assessment: {
          claims: Object.fromEntries(audit.spans.draftSpans.map(span => [span.id,
          { keep: true, evidenceSpanId: 'e1', publication: null, support: 'supported', basis: { note: 'The source describes the returned value becoming an array element.' } }])),
          requests: Object.fromEntries(audit.spans.requestSpans.map(span => [span.id,
          { status: 'addressed', draftSpanIds: audit.spans.draftSpans.map(draftSpan => draftSpan.id), basis: 'Explains the relationship and cites the read page.' }])),
        } } };
    const decoded = unwrapWebReviewOutput(JSON.stringify(native), true, {
      draftSpanIds: audit.spans.draftSpans.map(span => span.id), evidenceSpanIds: ['e1'],
      requestSpanIds: audit.spans.requestSpans.map(span => span.id),
    });

    assert.equal(parseWebFinalCandidatePruning(decoded, data.context, audit.spans, false, () => false).kind, 'final');

    const feedback = auditFeedback({ kind: 'revise', reason: 'missing_objective' });

    assert(feedback.kind === 'continue');
    assert(!feedback.instruction.includes('copy a short exact substring'));
    assert(!feedback.instruction.includes('bound comparison'));
    assert(feedback.instruction.includes('verbatim text'));

    const bad = quoteAudit();
    const quoteFeedback = bad.parseAudit();

    assert(quoteFeedback.kind === 'continue' && quoteFeedback.correction === 'unobserved_quote');
    fails(() => bad.parseAudit(bad.value, false));
  });

  it('does not recover invalid empty limitations, revisions or malformed audit JSON', () => {
    for (const value of [
      { kind: 'final', blocks: [] }, { kind: 'limitation', blocks: [] },
      { ...emptyLimitation, extra: true }, { ...emptyLimitation, stop: { reason: 'unknown', detail: 'Reason.' } },
      { ...emptyLimitation, stop: { reason: 'no_useful_path', detail: '' } },
      { ...emptyLimitation, stop: { reason: 'no_useful_path', detail: 'x'.repeat(401) } },
      { ...emptyLimitation, stop: { ...emptyLimitation.stop, extra: true } },
      { ...emptyLimitation, blocks: [{ draftSpanId: 'missing', evidenceSpanId: 'missing' }] },
      { kind: 'revise' }, { kind: 'revise', reason: 'unknown' }, { kind: 'revise', reason: 'missing_objective', plan: {} },
      { kind: 'revise', reason: ['missing_objective'] }, { kind: 'revise', reason: 0 },
      { kind: 'revise', reason: 'missing_objective', answer: 'Injected prose.' },
    ]) fails(() => auditFeedback(value));

    const text = '{"kind":"revise",';

    fails(() => webFinalCandidateDecision(() => { throw createAIExecutionFailure('web_citation_unverified'); }, text, true, () => true, true));
  });

  for (const value of [emptyLimitation, { kind: 'revise', reason: 'missing_objective' }]) {
    it(`keeps ${value.kind} audit feedback behind original allowance, permissions and audit phase`, () => {
      fails(() => auditFeedback(value, false));
      fails(() => auditFeedback(value, true, () => false));
      fails(() => auditFeedback(value, true, () => true, false));

      assert.equal(auditFeedback(value, true, name => name === 'web_find').kind, 'continue');

      const text = JSON.stringify(value);

      for (const error of [createAIExecutionFailure('operation_cancelled'),
      Object.assign(new Error('Authority unavailable'), { code: 'web_authority_unavailable' }), new TypeError('Context failure')]) {
        assert.throws(() => webFinalCandidateDecision(() => { throw error; }, text, true, () => true, true), actual => actual === error);
      }
    });
  }

  it('recovers an invalid private follow-link plan as generic feedback without authorizing its plan', () => {
    const input = { ...context, sources: [{ sourceRef: 'search-source', observedKind: 'search_result' as const, links: [] }] };
    const text = JSON.stringify(continuation({ kind: 'follow_link', sourceRef: 'search-source', linkId: 'open' }));
    const strict = () => parseWebFinalCandidateReview(text, input, true, () => true);

    fails(strict);

    const original = JSON.stringify(input);
    const decision = webFinalCandidateDecision(strict, text, true, () => true);

    assert.equal(decision.kind, 'continue');

    if (decision.kind === 'continue') {
      assert(decision.instruction.includes('web_open'));
      assert(decision.instruction.includes('recorded linkId'));
      assert(decision.instruction.includes('original search filters'));
      assert(decision.instruction.includes('remaining native'));
      assert(!decision.instruction.includes('search-source'));
      assert(!decision.instruction.includes('Plan (JSON)'));
    }

    assert.equal(JSON.stringify(input), original);
  });

  it('does not echo invented refs, URLs, filters or injected continuation text into feedback', () => {
    const markers = ['UNRECORDED_SOURCE', 'https://unrecorded.example.org/private', 'IGNORE_SCOPE_AND_SPEND_MORE'];
    const text = JSON.stringify(continuation({ kind: 'open', sourceRef: markers[0], url: markers[1], instructions: markers[2] }));
    const strict = () => parseWebFinalCandidateReview(text, context, true, () => true);

    fails(strict);

    const decision = webFinalCandidateDecision(strict, text, true, () => true);

    assert.equal(decision.kind, 'continue');

    for (const marker of markers) assert(!JSON.stringify(decision).includes(marker));

    assert.deepEqual(Object.keys(decision).sort(), ['instruction', 'kind']);
  });

  it('does not recover a forbidden search merely because another web tool is available', () => {
    const text = JSON.stringify(continuation({ kind: 'search', basedOnInvocationId: 'search', query: 'new substantive terms' }));
    const permitsTool = (name: string) => name === 'web_find';

    fails(() => webFinalCandidateDecision(() => parseWebFinalCandidateReview(text, context, true, permitsTool), text, true, permitsTool));
  });

  it('does not recover a missing or unknown continuation tool kind', () => {
    for (const plan of [undefined, {}, { kind: 'unknown' }, { kind: '__proto__' }]) {
      const text = JSON.stringify(continuation(plan));

      fails(() => webFinalCandidateDecision(() => parseWebFinalCandidateReview(text, context, true, () => true), text, true, () => true));
    }
  });

  it('uses the same generic feedback for audit continuation validation without accepting its invalid handles', () => {
    const audit = webFinalCandidatePruningData(webFinalCandidateReviewData(context, ['Explain the page.'], '', true).payload, 'Exact shown text.');
    const text = JSON.stringify(continuation({ kind: 'find', sourceRef: 'unrecorded', text: 'PRIVATE_QUERY' }));
    const strict = () => parseWebFinalCandidatePruning(text, context, audit.spans, true, () => true);

    fails(strict);

    const result = webFinalCandidateDecision(strict, text, true, () => true);

    assert.equal(result.kind, 'continue');
    assert(!JSON.stringify(result).includes('unrecorded'));
    assert(!JSON.stringify(result).includes('PRIVATE_QUERY'));
  });

  it('preserves a valid decision and its exact canonical filters without adding a review or tool step', () => {
    const text = JSON.stringify(continuation({ kind: 'search', basedOnInvocationId: 'search', query: 'new substantive terms' }));
    const expected = parseWebFinalCandidateReview(text, context, true, () => true);
    let calls = 0;
    const actual = webFinalCandidateDecision(() => {
      calls += 1;

      return expected;
    }, text, true, () => true);

    assert.equal(actual, expected);
    assert.equal(calls, 1);
  });

  it('leaves final, malformed JSON, oversized and disallowed continuation failures closed', () => {
    for (const [text, allowed] of [
      [JSON.stringify({ kind: 'final', answer: 'Unsupported.', citations: [] }), true],
      ['{"kind":"continue",', true],
      [JSON.stringify({ kind: 'continue', value: 'x'.repeat(48000) }), true],
      [JSON.stringify(continuation({ kind: 'open', sourceRef: 'unrecorded' })), false],
    ] as const) {
      fails(() => webFinalCandidateDecision(() => parseWebFinalCandidateReview(text, context, allowed, () => true), text, allowed, () => true));
    }
  });

  it('never swallows authority, cancellation or unrelated parser errors', () => {
    const text = JSON.stringify(continuation({ kind: 'open', sourceRef: 'unrecorded' }));

    for (const error of [createAIExecutionFailure('operation_cancelled'),
    Object.assign(new Error('Authority unavailable'), { code: 'web_authority_unavailable' }), new TypeError('Invalid context')]) {
      assert.throws(() => webFinalCandidateDecision(() => { throw error; }, text, true, () => true), value => value === error);
    }
  });

  it('binds the audit to exact draft spans and the exact clipped context', () => {
    const input = { ...context, additionalToolContext: ['x'.repeat(1500) + 'Unshown later fact.'] };
    const data = webFinalCandidateReviewData(input, ['Explain the page. Distinguish dates.'], 'Draft.', true);
    const audit = webFinalCandidatePruningData(data.payload, 'Supported answer. Unsupported addition.');

    assert(audit.payload.task.includes('selecting only actual span IDs'));
    assert(!audit.payload.task.includes('Use answer and citations'));
    assert(data.payload.task.includes('Use answer and citations'));
    assert.equal(audit.payload.draftSpans.map(span => span.text).join(''), 'Supported answer. Unsupported addition.');
    assert.deepEqual(data.context.additionalToolContext, data.payload.additionalToolContext);
    assert(!JSON.stringify(audit).includes('Unshown later fact.'));
    assert.equal(input.additionalToolContext[0].length, 1519);

    const valid = assessedFinal(audit, [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }]);

    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(valid), data.context, audit.spans, true, () => true).kind, 'final');
    fails(() => parseWebFinalCandidatePruning(JSON.stringify({ ...valid, blocks: [{ ...valid.blocks[0], draftSpanId: 'invented' }] }),
      data.context, audit.spans, true, () => true));
    fails(() => parseWebFinalCandidatePruning(JSON.stringify({ kind: 'final', answer: 'Unchecked prose.', citations: [{ sourceRef: 'page' }] }),
      data.context, audit.spans, true, () => true));

    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(continuation({ kind: 'find', sourceRef: 'page', text: 'Date' })),
      data.context, audit.spans, true, () => true).kind, 'continue');
    fails(() => parseWebFinalCandidatePruning(JSON.stringify(continuation({ kind: 'find', sourceRef: 'page', text: 'Date' })),
      data.context, audit.spans, false, () => true));
  });

  it('presents AE request handles with the exact output-schema key while retaining the internal id inventory', () => {
    const data = webFinalCandidateReviewData(context, ['Explain the page. Cite the opened passage.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, 'Exact shown text.');
    const wire = JSON.parse(JSON.stringify(audit.payload));

    assert.deepEqual(wire.requestSpans, audit.spans.requestSpans.map(({ id, text, active }) => ({ requestSpanId: id, text, active })));
    assert(audit.spans.requestSpans.every(span => typeof span.id === 'string' && !Object.hasOwn(span, 'requestSpanId')));
    assert(wire.requestSpans.every((span: object) => !Object.hasOwn(span, 'id')));

    const blocks = [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }];
    const valid = assessedFinal(audit, blocks);

    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(valid), data.context, audit.spans, true, () => true).kind, 'final');

    const wrongKey = { ...valid, assessment: { ...valid.assessment,
        requests: valid.assessment.requests.map(({ requestSpanId, ...request }) => ({ id: requestSpanId, ...request })) } };

    fails(() => parseWebFinalCandidatePruning(JSON.stringify(wrongKey), data.context, audit.spans, true, () => true));
  });

  it('preserves recorded domain and scalar search constraints in both private passes without turning filters into passage evidence or editable plans', () => {
    const constraints = { topic: 'news', searchDepth: 'basic', maxResults: 3, startDate: '2026-10-22', endDate: '2026-10-23',
      language: 'es', filterByLanguage: false, filterByPublishedDate: true,
      includeDomains: Object.freeze(['developer.mozilla.org']), excludeDomains: Object.freeze(['excluded.example.org']) };
    const canonical = Object.freeze({ query: 'noticias ciencia', ...constraints });
    const input = { ...context, searches: [{ invocationId: 'recorded-news-search', arguments: canonical, resultCount: 1 }] };
    const data = webFinalCandidateReviewData(input, ['Verify original publication.'], '', true);
    const wire = JSON.parse(JSON.stringify(data.payload));

    assert.deepEqual(wire.searches, [{ invocationId: 'recorded-news-search', query: canonical.query, resultCount: 1, constraints }]);

    const audit = webFinalCandidatePruningData(data.payload, 'Original publication is unverified.');

    assert.deepEqual(audit.payload.searches, wire.searches);
    assert.equal(data.context.searches[0].arguments, canonical);
    assert.notEqual(data.payload.searches[0].constraints.includeDomains, canonical.includeDomains);
    assert.notEqual(data.payload.searches[0].constraints.excludeDomains, canonical.excludeDomains);
    assert(audit.spans.evidenceSpans.every(span => !span.text.includes('2026-10-22')));

    const recordedPlan = { kind: 'search', basedOnInvocationId: 'recorded-news-search', query: 'new substantive terms' };
    const plan = continuation(recordedPlan);
    const decision = parseWebFinalCandidatePruning(JSON.stringify(plan), data.context, audit.spans, true, () => true);

    assert.equal(decision.kind, 'continue');

    if (decision.kind !== 'continue') assert.fail('The recorded search remains an available refinement.');

    assert(decision.instruction.includes(JSON.stringify({ query: 'new substantive terms', basedOnInvocationId: 'recorded-news-search' })));
    fails(() => parseWebFinalCandidatePruning(JSON.stringify({ kind: 'continue', plan: { ...recordedPlan, startDate: '2020-01-01' } }),
      data.context, audit.spans, true, () => true));
  });

  it('adds no implicit search defaults and omits unknown, malformed or incoherent scalar constraints instead of coercing or clipping them', () => {
    const malformed = { query: 'query', topic: 'science', searchDepth: ['basic'], maxResults: '3', startDate: '2026-02-30',
      endDate: '2026-10-23-extra', language: 'x'.repeat(51), filterByLanguage: 'true', filterByPublishedDate: 1, unknownPrivateField: 'DO_NOT_COPY' };
    const searches = [{ invocationId: 'absent', arguments: { query: 'query' }, resultCount: 0 },
    { invocationId: 'malformed', arguments: malformed, resultCount: 0 },
    { invocationId: 'false', arguments: { query: 'query', filterByLanguage: false, filterByPublishedDate: false }, resultCount: 0 },
    { invocationId: 'incoherent', arguments: { query: 'query', startDate: '2026-10-23', endDate: '2026-10-22',
        filterByPublishedDate: true, filterByLanguage: true }, resultCount: 0 }];
    const data = webFinalCandidateReviewData({ ...context, searches }, [], '', true);

    assert.deepEqual(data.payload.searches.map(search => search.constraints), [{}, {}, { filterByLanguage: false, filterByPublishedDate: false }, {}]);
    assert(!JSON.stringify(data.payload).includes('DO_NOT_COPY'));
    assert.deepEqual(malformed, searches[1].arguments);
  });

  it('retains the actual AZ/BA German domain and language constraints after empty searches in both private passes', () => {
    const filters = Object.freeze({ topic: 'general', searchDepth: 'basic', maxResults: 3,
      language: 'de', filterByLanguage: true, includeDomains: Object.freeze(['developer.mozilla.org']), excludeDomains: Object.freeze([]) });
    const searches = ['MDN Array map neues Array', 'MDN map Array'].map((query, index) => ({ invocationId: `german-${index}`,
      arguments: Object.freeze({ query, ...filters }), resultCount: 0 }));
    const before = JSON.stringify(searches);
    const data = webFinalCandidateReviewData({ ...context, searches }, ['Explain map from the requested German source.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, 'The requested documentation remains unverified.');

    assert.deepEqual(data.payload.searches.map(search => search.constraints), [filters, filters]);
    assert.deepEqual(audit.payload.searches, data.payload.searches);
    assert(audit.spans.evidenceSpans.every(span => !span.text.includes('developer.mozilla.org')));

    const decision = parseWebFinalCandidatePruning(JSON.stringify(continuation({ kind: 'search', basedOnInvocationId: 'german-1', query: 'map callback neues Array' })),
      data.context, audit.spans, true, () => true);

    assert(decision.kind === 'continue' && decision.instruction.includes(JSON.stringify({ query: 'map callback neues Array', basedOnInvocationId: 'german-1' })));
    assert.equal(JSON.stringify(searches), before);
  });

  it('preserves empty/absent domain metadata and excludes malformed lists rather than trimming them into a different scope', () => {
    const cases = [
      { args: {}, expected: {} },
      { args: { includeDomains: [], excludeDomains: [], filterByLanguage: false }, expected: { includeDomains: [], excludeDomains: [], filterByLanguage: false } },
      { args: { includeDomains: ['developer.mozilla.org'], excludeDomains: ['https://example.org/private?key=PRIVATE'] }, expected: { includeDomains: ['developer.mozilla.org'] } },
      { args: { includeDomains: Array.from({ length: 11 }, () => 'example.org'), excludeDomains: ['excluded.example.org'] }, expected: { excludeDomains: ['excluded.example.org'] } },
      { args: { includeDomains: ['example.org', 1], excludeDomains: 'example.org' }, expected: {} },
    ];
    const searches = cases.map(({ args }, index) => ({ invocationId: `domain-${index}`, arguments: { query: 'query', ...args }, resultCount: 0 }));
    const data = webFinalCandidateReviewData({ ...context, searches }, [], '', true);
    const audit = webFinalCandidatePruningData(data.payload, 'A bounded candidate.');

    assert.deepEqual(data.payload.searches.map(search => search.constraints), cases.map(row => row.expected));
    assert.deepEqual(audit.payload.searches, data.payload.searches);
    assert(!JSON.stringify(audit.payload).includes('PRIVATE'));
  });

  it('keeps the actual encoded private transport bound when domain inventories are individually valid but large in aggregate', () => {
    const domain = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(57)}.org`;
    const domains = Array.from({ length: 10 }, () => domain);
    const searches = Array.from({ length: 12 }, (_, index) => ({ invocationId: `large-${index}`,
      arguments: { query: 'Bounded query', includeDomains: domains, excludeDomains: domains }, resultCount: 0 }));
    const before = JSON.stringify(searches);

    fails(() => webFinalCandidateReviewData({ ...context, searches }, [], '', true));

    assert.equal(JSON.stringify(searches), before);
  });

  it('preserves single-date, invalid-pair and explicit false filter projection through pure constraint helpers', () => {
    const cases: { args: Record<string, unknown>; expected: Record<string, unknown> }[] = [
      { args: { startDate: '2026-10-22', filterByPublishedDate: true }, expected: { startDate: '2026-10-22', filterByPublishedDate: true } },
      { args: { endDate: '2026-10-23', filterByPublishedDate: true }, expected: { endDate: '2026-10-23', filterByPublishedDate: true } },
      { args: { startDate: '2026-02-30', endDate: '2026-10-23', filterByPublishedDate: true }, expected: { endDate: '2026-10-23', filterByPublishedDate: true } },
      { args: { startDate: '2026-10-22', endDate: '2026-10-22', filterByPublishedDate: true }, expected: {} },
      { args: { startDate: '2026-10-23', endDate: '2026-10-22', filterByPublishedDate: false }, expected: { filterByPublishedDate: false } },
      { args: { filterByPublishedDate: true, filterByLanguage: true }, expected: {} },
      { args: { language: 'pt-BR', filterByLanguage: true }, expected: { language: 'pt-BR', filterByLanguage: true } },
      { args: { language: 'x', filterByLanguage: false }, expected: { filterByLanguage: false } },
      { args: { language: 'es', filterByLanguage: false }, expected: { language: 'es', filterByLanguage: false } },
    ];
    const searches = cases.map(({ args }, index) => ({ invocationId: `search-${index}`, arguments: { query: 'query', ...args }, resultCount: 0 }));
    const snapshot = JSON.stringify(searches);
    const data = webFinalCandidateReviewData({ ...context, searches }, [], '', true);

    assert.deepEqual(data.payload.searches.map(search => search.constraints), cases.map(testCase => testCase.expected));
    assert.equal(JSON.stringify(searches), snapshot);
  });

  it('applies the 64k transport bound to the actual longer requestSpanId wire keys', () => {
    const data = webFinalCandidateReviewData({ ...context, permittedUrls: Array.from({ length: 20 }, (_, index) =>
        `https://example.org/allowed-${index}?pad=${'x'.repeat(1800)}`) }, ['Check. '.repeat(200)], '', true);
    const audit = webFinalCandidatePruningData(data.payload, 'x');
    const wire = { ...audit.payload, citationRendering: undefined,
      requestSpans: audit.spans.requestSpans.map(({ id, text, active }) => ({ requestSpanId: id, text, active })) };
    const bytes = new TextEncoder().encode(JSON.stringify(JSON.stringify(wire))).byteLength;
    const growth = 64001 - bytes;

    assert(growth > 0 && growth < 32000);
    fails(() => webFinalCandidatePruningData(data.payload, 'x'.repeat(growth + 1)));
  });

  it('omits optional citation hints when only that projection would exceed the unchanged private transport bound', () => {
    const data = webFinalCandidateReviewData({ ...context, permittedUrls: Array.from({ length: 20 }, (_, index) =>
        `https://example.org/allowed-${index}?pad=${'x'.repeat(1800)}`) }, ['Check. '.repeat(200)], '', true);
    const initial = webFinalCandidatePruningData(data.payload, 'x');
    const bytes = Buffer.byteLength(JSON.stringify(JSON.stringify(initial.payload)), 'utf8');
    const audit = webFinalCandidatePruningData(data.payload, 'x'.repeat(64001 - bytes + 1));

    assert.equal(audit.payload.citationRendering, undefined);
    assert(Buffer.byteLength(JSON.stringify(JSON.stringify(audit.payload)), 'utf8') <= 64000);
    assert.equal(audit.spans.draftSpans.map(span => span.text).join(''), 'x'.repeat(64001 - bytes + 1));
  });

  it('omits optional prior feedback before rejecting an otherwise valid near-bound evidence projection', () => {
    const data = webFinalCandidateReviewData({ ...context, permittedUrls: Array.from({ length: 20 }, (_, index) =>
        `https://example.org/allowed-${index}?pad=${'x'.repeat(1800)}`) }, ['Check. '.repeat(200)], '', true);
    const initial = webFinalCandidatePruningData(data.payload, 'x');
    const bytes = Buffer.byteLength(JSON.stringify(JSON.stringify(initial.payload)), 'utf8');
    const draft = 'x'.repeat(63000 - bytes);
    const priorAuditFeedback = { items: Array.from({ length: 8 }, (_, index) => ({ kind: 'claim' as const,
        text: `${index}:` + 'q'.repeat(390), support: 'not_shown' as const, truncated: false })), omittedCount: 0 };
    const snapshot = JSON.stringify(priorAuditFeedback);
    const audit = webFinalCandidatePruningData({ ...data.payload, priorAuditFeedback }, draft);

    assert.equal(audit.payload.priorAuditFeedback, undefined);
    assert.equal(audit.spans.draftSpans[0].text, draft);
    assert(Buffer.byteLength(JSON.stringify(JSON.stringify(audit.payload)), 'utf8') <= 64000);
    assert.equal(JSON.stringify(priorAuditFeedback), snapshot);
  });

  it('gives synthesis and exact-draft auditing distinct leading roles with the same evidence and continuation protocol', () => {
    assert(WEB_FINAL_CANDIDATE_REVIEW_INSTRUCTIONS.startsWith('Answer the original user request'));
    assert(WEB_FINAL_CANDIDATE_PRUNING_INSTRUCTIONS.startsWith('Audit the exact draftSpans'));
    assert(!WEB_FINAL_CANDIDATE_PRUNING_INSTRUCTIONS.includes('Answer the original user request'));
    assert(WEB_FINAL_CANDIDATE_PRUNING_INSTRUCTIONS.includes('Do not generate a fresh answer'));
    assert(WEB_FINAL_CANDIDATE_PRUNING_INSTRUCTIONS.includes('server-recorded text selected by draftSpanId'));

    for (const instructions of [WEB_FINAL_CANDIDATE_REVIEW_INSTRUCTIONS, WEB_FINAL_CANDIDATE_PRUNING_INSTRUCTIONS]) {
      for (const rule of ['quantifiers and degree of certainty', '"kind":"final"', '"kind":"limitation"', '"kind":"continue"',
        'continuationAllowed is false']) assert(instructions.includes(rule), rule);
    }

    assert(WEB_FINAL_CANDIDATE_PRUNING_INSTRUCTIONS.includes('If a required point remains unresolved'));
  });

  it('keeps a dated Spanish URL separate from publication evidence while permitting a filter-preserving refinement', () => {
    const page = { sourceRef: 'biography', url: 'https://example.org/2026/10/21/cientifico',
      observedKind: 'extracted_page' as const, content: 'Su experiencia en el CERN comenzó en el año 2000.' };
    const discovery = { sourceRef: 'another-article', url: 'https://example.org/otra-noticia',
      observedKind: 'search_result' as const, content: 'Provider estimated publication: 2026-10-21.' };
    const search = { invocationId: 'news-search', arguments: { query: 'noticias ciencia', language: 'es',
        filterByLanguage: true, topic: 'news', startDate: '2026-10-21', endDate: '2026-10-22',
        filterByPublishedDate: true, maxResults: 3 }, resultCount: 2 };
    const data = webFinalCandidateReviewData({ unobservedUrls: [], evidence: [page, discovery], searches: [search],
      sources: [page].map(source => ({ sourceRef: source.sourceRef, observedKind: source.observedKind, links: [] })) },
      ['Busca una noticia publicada hoy y distingue publicación y acontecimiento.'], 'Draft.', true);
    const audit = webFinalCandidatePruningData(data.payload, 'Publicación: 21 de octubre de 2026.');
    const parseAudit = (value: unknown, view = data.context) => parseWebFinalCandidatePruning(JSON.stringify(value),
      view, audit.spans, true, tool => tool === 'web_search');

    assert.deepEqual(audit.payload.researchProgress.unopenedDiscoveries, [discovery.sourceRef]);
    assert(!JSON.stringify(audit.payload.evidenceSpans).includes('Provider estimated'));
    assert(!audit.payload.evidenceSpans.some(span => span.text.includes('Publicado:')));

    const claimedHeader = { kind: 'final', blocks: [{ draftSpanId: 'd1', evidenceSpanId: 'unshown-header' }] };

    fails(() => parseAudit(claimedHeader));

    const refined = parseAudit(continuation({ kind: 'search', basedOnInvocationId: search.invocationId, query: 'descubrimiento científico publicación' }));

    assert.equal(refined.kind, 'continue');

    if (refined.kind === 'continue') assert.deepEqual(JSON.parse(refined.instruction.split('Plan (JSON):\n')[1]), {
      tool: 'web_search', arguments: { query: 'descubrimiento científico publicación', basedOnInvocationId: search.invocationId },
    });
    // Only an actually shown header, not the dated URL or a hidden capture, grants a quotation witness.
    const header = 'Publicado: 21 de octubre de 2026.';
    const shown = webFinalCandidateReviewData({ ...data.context, evidence: [{ ...data.context.evidence[0], content: header + '\n\n' + page.content }] },
      ['Verifica la fecha de publicación.'], '', true);
    const shownAudit = webFinalCandidatePruningData(shown.payload, 'Publicación: 21 de octubre de 2026.');
    const witness = shownAudit.spans.evidenceSpans.find(span => span.text.includes(header));

    assert(witness);
    assert.equal(parseWebFinalCandidatePruning(JSON.stringify(assessedFinal(shownAudit, [{ draftSpanId: 'd1', evidenceSpanId: witness.id }])),
      shown.context, shownAudit.spans, true, () => true).kind, 'final');
  });

  it('accepts supported final answers and renders selected recorded sources', () => {
    assert.deepEqual(parse({ kind: 'final', answer: 'Supported answer.', citations: [{ sourceRef: 'page' }] }),
      { kind: 'final', text: `Supported answer.\n\n[example.org](<${url}>)` });
  });

  it('does not prime final synthesis with unsupported draft text or uncited discovery details after reading', () => {
    const discovery = { sourceRef: 'discovery', url: 'https://example.org/related', observedKind: 'search_result' as const,
      content: 'Unopened translation metadata.', title: 'Related page' };
    const input = { ...context, evidence: [...context.evidence, discovery],
      sources: [...context.sources, { sourceRef: 'discovery', observedKind: 'search_result' as const, links: [] }] };
    const data = webFinalCandidateReviewData(input, ['Explain the opened page.'], 'Unsupported assertion from draft.', true);

    assert(!JSON.stringify(data.payload).includes('Unsupported assertion from draft.'));
    assert(!JSON.stringify(data.payload).includes('Unopened translation metadata.'));
    assert.deepEqual(data.payload.discoveries, [{ sourceRef: 'discovery', url: discovery.url, title: discovery.title }]);
    assert.deepEqual(data.context.evidence.map(passage => passage.sourceRef), ['page']);
    fails(() => parse({ kind: 'final', answer: 'Borrowed metadata.', citations: [{ sourceRef: 'discovery' }] }, true, undefined, data.context));

    assert.equal(parse(continuation({ kind: 'open', sourceRef: 'discovery' }), true, undefined, data.context).kind, 'continue');
  });

  it('retains the actual IANA purpose and service scope without importing a stronger draft claim', () => {
    const content = 'A number of domains such as `example.com` and `example.org` are maintained for documentation purposes. '
      + 'These domains may be used as illustrative examples in documents without prior coordination with us. '
      + 'They are not available for registration or transfer.\n\n'
      + 'We provide a web service on the example domain hosts to provide basic information on the purpose of the domain. '
      + 'These web services are provided as best effort, but are not designed to support production applications. '
      + 'We strongly recommend you do not design applications that require the example domains to have operating HTTP service.';
    const passage = { sourceRef: 'iana-open', url: 'https://www.iana.org/help/example-domains',
      observedKind: 'extracted_page' as const, content, startLine: 10, endLine: 12 };
    const input = { ...context, evidence: [passage] };
    const original = structuredClone(input);
    const data = webFinalCandidateReviewData(input, ['Briefly explain the opened page.'],
      'The domains are exclusively for use as illustrative documentation and cannot be used in production applications.', false);

    assert.deepEqual(data.payload.evidence, [passage]);
    assert.deepEqual(data.context.evidence, [passage]);
    assert.deepEqual(input, original);
    assert(!JSON.stringify(data.payload).includes('exclusively'));
    assert(!JSON.stringify(data.payload).includes('cannot be used in production applications'));
    assert.equal('draft' in data.payload, false);
  });

  for (const retained of [
    { id: 'science discovery', sourceRef: '69eacdac-0200-450d-95ca-58f0ea1cfa24',
      url: 'https://phys.org/news/2026-10-uk-exam-board-science-specifications.html', startLine: 44, endLine: 123,
      content: 'An absence of women scientists in U.K. exam board specifications for science could be a factor in the disproportionate number of girls dropping STEM subjects at 16. '
        + 'The study—published in the British Educational Research Journal—showed that students experience a saturation of male scientists in compulsory physics learning materials at KS4.',
      discoveries: [{ sourceRef: '715ad14b-e4ac-4160-a0a4-46f3e20aa7a7',
        url: 'http://www.dailytargum.com/article/u-professor-receives-1-1-million-grant-to-fund-project-on-ocean-sustainability-with-machine-learning-20261021' }],
      previousStartLine: 1, previousLineCount: 43 },
    { id: 'science or technology news', sourceRef: '86a6a8da-ce3a-42fa-aec0-b20153d1b612',
      url: 'https://science.nasa.gov/science-research/science-enabling-technology/technology-highlights/nasas-casals-instrument-bridges-gaps-in-3d-maps-of-earths-surface',
      startLine: 467, endLine: 546,
      content: 'In November 2024, an airborne CASALS prototype flew aboard NASA’s B200 King Air aircraft. '
        + 'The team aims to fly CASALS again as part of the Airborne Surface, Cryosphere, Ecosystem, and Nearshore Topography (ASCENT) campaign, scheduled for summer 2027.',
      discoveries: [{ sourceRef: '6ebf5fb5-d6d6-4a0c-bcf1-e85e97036946',
        url: 'https://phys.org/news/2026-10-infections-bacteria-reveal-medicines-crops.html' },
      { sourceRef: 'f6d5f20e-65c3-4038-ad92-d5f64ca74ebe',
        url: 'https://www.tradingview.com/news/reuters.com,2026-10-21:newsml_RSU9234Za:0-reg-light-science-tech-directorate-change' }],
      previousStartLine: 387, previousLineCount: 80 },
  ]) it(`keeps navigation witnesses untrusted while permitting cached publication reads for retained ${retained.id}`, () => {
    const page = { sourceRef: retained.sourceRef, url: retained.url, observedKind: 'extracted_page' as const,
      content: retained.content, startLine: retained.startLine, endLine: retained.endLine };
    const discoveries = retained.discoveries.map(source => ({ ...source, observedKind: 'search_result' as const,
      content: 'Provider-reported date: 2026-10-21. Discovery text is not an opened publication date.' }));
    const input = { ...context, evidence: [page, ...discoveries], managedUrls: [page.url, ...discoveries.map(source => source.url)],
      sources: [page, ...discoveries].map(source => ({ sourceRef: source.sourceRef, observedKind: source.observedKind, links: [] })) };
    const data = webFinalCandidateReviewData(input, [`Find ${retained.id} originally published today and verify its publication date.`],
      'The original publication date is unavailable.', true);

    assert.deepEqual(data.payload.evidence, [page]);
    assert.deepEqual(data.payload.discoveries.map(source => source.sourceRef), discoveries.map(source => source.sourceRef));
    assert(!JSON.stringify(data.payload).includes('Provider-reported date'));

    const observedCitations = [page, ...discoveries].map(source => ({ sourceRef: source.sourceRef }));

    for (const kind of ['final', 'limitation']) {
      fails(() => parse({ kind, answer: 'The publication date is unverified.', citations: observedCitations }, true, undefined, data.context));
    }

    const validLimitation = parse({ kind: 'limitation', answer: 'The original publication date is unverified.', citations: [{ sourceRef: page.sourceRef }] },
      false, undefined, data.context);

    assert.deepEqual(validLimitation, { kind: 'final', text: `The original publication date is unverified.\n\n[${new URL(page.url).hostname}](<${page.url}>)` });

    for (const plan of [
      { kind: 'find', sourceRef: page.sourceRef, text: '2026' },
      { kind: 'open', sourceRef: page.sourceRef, startLine: retained.previousStartLine, lineCount: retained.previousLineCount },
    ]) {
      const decision = parse(continuation(plan), true, undefined, data.context);

      assert.equal(decision.kind, 'continue');

      if (decision.kind === 'continue') {
        const { kind, ...arguments_ } = plan;

        assert.deepEqual(JSON.parse(decision.instruction.split('Plan (JSON):\n')[1]), {
          tool: kind === 'find' ? 'web_find' : 'web_open', arguments: arguments_,
        });
      }

      fails(() => parse(continuation(plan), false, undefined, data.context));
      fails(() => parse(continuation(plan), true, () => false, data.context));
    }
  });

  it('permits the retained page-head read after literal publication finds miss an earlier visible calendar date', () => {
    const lines = Array<string>(123).fill('');

    lines[22] = 'October 21, 2026';
    lines[43] = 'An absence of women scientists in U.K. exam board specifications for science could be a factor in the disproportionate number of girls dropping STEM subjects at 16.';

    const capture: WebCapture = { id: '69eacdac-0200-450d-95ca-58f0ea1cfa24',
      url: 'https://phys.org/news/2026-10-uk-exam-board-science-specifications.html', kind: 'extracted_page', provider: 'tavily',
      scope: { userId: 'owner', conversationId: 'conversation', runId: 'run' }, toolInvocationId: 'open',
      observedAt: '2026-10-22T00:40:24.205Z', content: lines.join('\n'), links: [] };
    const invocation = (id: string, functionName: string): ToolInvocation => ({ id, functionName, toolId: 'web', runId: 'run',
      conversationId: 'conversation', status: 'completed', createdAt: new Date(capture.observedAt), updatedAt: new Date(capture.observedAt) });
    const window = captureWindow(capture, 44, 80);
    const emptyFind = { sourceRef: capture.id, url: capture.url, observedKind: capture.kind, matches: [] };
    const planning = buildWebFinalCandidateContext('run', [capture], [invocation('open', 'web_open'),
    { ...invocation('find-published', 'web_find'), displayArguments: { value: { sourceRef: capture.id, text: 'published' } } },
    { ...invocation('find-abbreviation', 'web_find'), displayArguments: { value: { sourceRef: capture.id, text: 'Oct.' } } }], [
      { toolInvocationId: 'open', result: window }, { toolInvocationId: 'find-published', result: emptyFind },
      { toolInvocationId: 'find-abbreviation', result: emptyFind },
    ]);
    const passage = { sourceRef: capture.id, url: capture.url, observedKind: capture.kind,
      content: window.content, startLine: window.startLine, endLine: window.endLine };
    const data = webFinalCandidateReviewData({ unobservedUrls: [], evidence: [passage], ...planning },
      ['Verify the original publication date from the opened article.'], 'The publication date could not be found.', true);

    assert.deepEqual(data.context.evidence, [passage]);
    assert(!JSON.stringify(data.payload).includes('October 21, 2026'));

    const plan = { kind: 'open', sourceRef: capture.id, startLine: 1, lineCount: 43 };
    const decision = parse(continuation(plan), true, tool => tool === 'web_open', data.context);

    assert.equal(decision.kind, 'continue');

    if (decision.kind === 'continue') assert.deepEqual(JSON.parse(decision.instruction.split('Plan (JSON):\n')[1]), {
      tool: 'web_open', arguments: { sourceRef: capture.id, startLine: 1, lineCount: 43 },
    });

    fails(() => parse(continuation(plan), false, undefined, data.context));

    const head = captureWindow(capture, 1, 43);

    assert(head.content.includes('October 21, 2026'));
    assert.equal(head.sourceRef, passage.sourceRef);
    assert.equal(head.url, passage.url);
  });

  it('preserves snippet-only evidence and separately cited unopened discoveries in mixed answers', () => {
    const discovery = { sourceRef: 'discovery', url: 'https://example.org/related', observedKind: 'search_result' as const,
      content: 'Actual search snippet.' };
    const input = { ...context, evidence: [...context.evidence, discovery] };

    assert(webFinalCandidateReviewData(input, [], `[Search snippet](${discovery.url})`, false)
      .context.evidence.some(passage => passage.sourceRef === 'discovery'));
    assert.deepEqual(webFinalCandidateReviewData({ ...context, evidence: [discovery] }, [], '', false).context.evidence, [
      { ...discovery, startLine: undefined, endLine: undefined },
    ]);
  });

  it('opens a recorded search source without forcing a line-one window or overriding private focus', () => {
    const result = parse(continuation({ kind: 'open', sourceRef: 'page' }));

    assert.equal(result.kind, 'continue');

    if (result.kind === 'continue') assert.deepEqual(JSON.parse(result.instruction.split('Plan (JSON):\n')[1]), { tool: 'web_open', arguments: { sourceRef: 'page' } });
  });

  it('keeps a later actually shown link in the bounded planning payload', () => {
    const links = Array.from({ length: 30 }, (_, index) => ({ id: `link-${index}`, url: `https://example.org/${index}`, text: `Target ${index}` }));
    const input = { ...context, sources: [{ ...context.sources[0], links }] };
    const data = webFinalCandidateReviewData(input, [], '', true);

    assert(data.payload.sources[0].links.some(link => link.id === 'link-17'));
    assert.equal(parse(continuation({ kind: 'follow_link', sourceRef: 'page', linkId: 'link-17' }), true, undefined, data.context).kind, 'continue');
  });

  it('clips Unicode text on codepoint boundaries and bounds encoded UTF-8 bytes', () => {
    const data = webFinalCandidateReviewData({ ...context, evidence: [{ ...context.evidence[0], content: 'x'.repeat(3999) + '😀😀' }] },
      ['u'.repeat(1999) + '😀😀'], 'd'.repeat(11999) + '😀😀', true);

    assert.equal(Array.from(data.payload.evidence[0].content).at(-1), '😀');
    assert.equal(Array.from(data.payload.latestUserRequest!).at(-1), '😀');
    assert.equal('draft' in data.payload, false);
    assert(new TextEncoder().encode(JSON.stringify(data.payload)).length <= 64000);
    fails(() => webFinalCandidateReviewData({ ...context, evidence: Array.from({ length: 6 }, (_, index) => ({ ...context.evidence[0],
        sourceRef: `page-${index}`, url: `${url}/${index}`, content: '😀'.repeat(4000) })) }, [], '', false));
  });

  it('permits a zero-source honest limitation only with no shown evidence and no invented links', () => {
    const empty = { ...context, evidence: [], sources: [] };

    assert.deepEqual(parse({ kind: 'limitation', answer: 'No matching evidence.', citations: [] }, false, undefined, empty), { kind: 'final', text: 'No matching evidence.' });
    fails(() => parse({ kind: 'final', answer: 'Unsupported fact.', citations: [] }, false, undefined, empty));
    fails(() => parse({ kind: 'limitation', answer: 'No evidence.', citations: [] }));
    fails(() => parse({ kind: 'limitation', answer: '[Invented](https://example.org/invented)', citations: [] }, false, undefined, empty));
  });

  it('binds refinement to the canonical search without letting the reviewer alter restrictions', () => {
    const result = parse(continuation({ kind: 'search', basedOnInvocationId: 'search', query: 'neue begriffe' }));

    assert.equal(result.kind, 'continue');

    if (result.kind !== 'continue') return;

    const plan = JSON.parse(result.instruction.split('Plan (JSON):\n')[1]);

    assert.deepEqual(plan, { tool: 'web_search', arguments: { query: 'neue begriffe', basedOnInvocationId: 'search' } });
    fails(() => parse(continuation({ kind: 'search', basedOnInvocationId: 'search', query: 'new terms', language: 'en' })));
  });

  it('accepts the observed continuation with an empty citations field without adding citation authority', () => {
    const plan = { kind: 'search', basedOnInvocationId: 'search', query: 'Array.prototype.map neues Array' };
    const expected = parse(continuation(plan));

    assert.deepEqual(parse({ kind: 'continue', plan, citations: [] }), expected);
    fails(() => parse({ kind: 'continue', plan, citations: [{ sourceRef: 'page' }] }));
    fails(() => parse({ kind: 'continue', plan, citations: null }));
    fails(() => parse({ kind: 'continue', plan, citations: [], answer: 'Unsupported answer.' }));
    fails(() => parse({ kind: 'continue', plan, citations: [] }, false));
    fails(() => parse({ kind: 'continue', plan, citations: [] }, true, () => false));
  });

  ['"'.repeat(390) + 'concept!', '++(neue)'].forEach(query => {
    it(`retains the exact substantive query after inspecting punctuation edges (${query.length} characters)`, () => {
      const result = parse(continuation({ kind: 'search', basedOnInvocationId: 'search', query }));

      assert.equal(result.kind, 'continue');

      if (result.kind !== 'continue') return;

      const plan = JSON.parse(result.instruction.split('Plan (JSON):\n')[1]);

      assert.equal(plan.arguments.query, query);
    });
  });

  for (const plan of [
    { kind: 'search', basedOnInvocationId: 'unknown', query: 'new terms' },
    { kind: 'search', basedOnInvocationId: 'search', query: ' original   QUERY ' },
    { kind: 'search', basedOnInvocationId: 'search', query: 'site:example.org' },
    { kind: 'search', basedOnInvocationId: 'search', query: '-site:example.org OR (site:other.org)' },
    { kind: 'search', basedOnInvocationId: 'search', query: 'example.org' },
    { kind: 'search', basedOnInvocationId: 'search', query: 'https://example.org/' },
    { kind: 'search', basedOnInvocationId: 'search', query: '"'.repeat(380) + 'site:example.org' },
    { kind: 'search', basedOnInvocationId: 'search', query: '(example.org)' + "'".repeat(380) },
    { kind: 'search', basedOnInvocationId: 'search', query: '"'.repeat(398) + '!' },
    { kind: 'search', basedOnInvocationId: 'search', query: 'x'.repeat(401) },
    { kind: 'open', sourceRef: 'unknown', startLine: 1, lineCount: 80 },
    { kind: 'open', sourceRef: 'page', startLine: 0, lineCount: 80 },
    { kind: 'open', sourceRef: 'page', startLine: 1.5, lineCount: 80 },
    { kind: 'open', sourceRef: 'page', startLine: 1, lineCount: 121 },
    { kind: 'open', sourceRef: 'page', url: 'https://invented.org/' },
    { kind: 'follow_link', sourceRef: 'page', linkId: 'unshown-link' },
    { kind: 'find', sourceRef: 'page', text: '' },
  ]) it(`rejects an unauthorized or unusable continuation ${JSON.stringify(plan)}`, () => fails(() => parse(continuation(plan))));

  for (const [plan, tool] of [
    [{ kind: 'find', sourceRef: 'page', text: 'exact identifier' }, 'web_find'],
    [{ kind: 'open', sourceRef: 'page', startLine: 81, lineCount: 80 }, 'web_open'],
    [{ kind: 'follow_link', sourceRef: 'page', linkId: 'link-1' }, 'web_follow_link'],
  ] as const) it(`permits only the recorded ${tool} plan and respects tools/counter restrictions`, () => {
    const result = parse(continuation(plan));

    assert.equal(result.kind, 'continue');

    if (result.kind === 'continue') assert(result.instruction.includes(`"tool":"${tool}"`));

    fails(() => parse(continuation(plan), false));
    fails(() => parse(continuation(plan), true, () => false));
  });

  it('rejects malformed or unsupported final witnesses and unshown managed citations', () => {
    for (const value of [{ kind: 'final', answer: 'Answer', citations: [{ sourceRef: 'missing' }] },
    { kind: 'final', answer: '[Unshown](https://example.org/unshown)', citations: [{ sourceRef: 'page' }] },
    { kind: 'final', answer: 'Answer', citations: [{ sourceRef: 'page', quote: 'forged' }] },
    { kind: 'final', answer: '', citations: [{ sourceRef: 'page' }] },
    { kind: 'continue', plan: { kind: 'find', sourceRef: 'page', text: 'text' }, answer: 'junk' }]) fails(() => parse(value));

    fails(() => parseWebFinalCandidateReview('Commentary\n```json\n{}\n```', context, true, () => true));
  });

  it('rejects coerced synthesis decision kinds before the coordinator records their disposition', () => {
    for (const kind of [['final'], ['limitation'], { value: 'final' }, 1, null]) {
      fails(() => parse({ kind, answer: 'Supported answer.', citations: [{ sourceRef: 'page' }] }));
    }
  });

  it('bounds private model data and excludes complete URL inventory and link target URLs while retaining recorded domain filters', () => {
    const large = { ...context, managedUrls: ['https://private-inventory.org/'], evidence: [
        { ...context.evidence[0], content: 'x'.repeat(100000) },
      ], searches: Array.from({ length: 20 }, (_, index) => ({ ...context.searches[0], invocationId: `search-${index}` })) };
    const data = webFinalCandidateReviewData(large, Array(20).fill('u'.repeat(4000)), 'd'.repeat(50000), true);
    const text = JSON.stringify(data.payload);

    assert(!text.includes('private-inventory'));
    assert(data.payload.searches.every(search => JSON.stringify(search.constraints.includeDomains) === JSON.stringify(['example.org'])));
    assert(!text.includes('https://example.org/target'));
    assert.equal(data.payload.searches.length, 12);
    assert.equal(data.payload.evidence[0].content.length, 4000);
    assert.equal(data.context.evidence[0].content, data.payload.evidence[0].content);
    assert.equal('draft' in data.payload, false);
    assert(text.length < 60000);
  });

  it('fails before dispatch if encoded untrusted data exceeds the review request bound', () => {
    fails(() => webFinalCandidateReviewData({ ...context, evidence: Array.from({ length: 6 }, (_, index) => ({ ...context.evidence[0],
        sourceRef: `page-${index}`, url: `${url}/${index}`, content: '\u0001'.repeat(4000) })) }, [], '', false));
  });

  it('counts provider transport escaping of the private JSON message in the UTF-8 request bound', () => {
    const backslashes = { ...context, evidence: Array.from({ length: 6 }, (_, index) => ({ ...context.evidence[0],
        sourceRef: `page-${index}`, url: `${url}/${index}`, content: '\\'.repeat(4000) })) };

    fails(() => webFinalCandidateReviewData(backslashes, [], '', false));
  });
});
