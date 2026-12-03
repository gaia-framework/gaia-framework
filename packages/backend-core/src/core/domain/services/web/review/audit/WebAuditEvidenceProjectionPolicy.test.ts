import assert from 'node:assert/strict';
import { projectWebAuditEvidence, type WebAuditEvidenceSpan } from './WebAuditEvidenceProjectionPolicy.js';

const page = { sourceRef: 'capture-one', url: 'https://example.org/article', observedKind: 'extracted_page' as const };

describe('WebAuditEvidenceProjectionPolicy', () => {
  it('removes repeated complete source tuples while preserving exact span text, IDs and immutable inputs', () => {
    const spans = Object.freeze([
      Object.freeze({ id: 'e1', text: 'First actual paragraph.\r\n📖 Café.', ...page }),
      Object.freeze({ id: 'e2', text: 'Second actual paragraph.', ...page, contextIndex: 0 }),
    ]);
    const before = structuredClone(spans);
    const result = projectWebAuditEvidence(spans);

    assert.deepEqual(result.evidenceSources, [{ sourceKey: 'source_1', ...page }]);
    assert.deepEqual(result.evidenceSpans, [
      { id: 'e1', text: spans[0].text, sourceKey: 'source_1' },
      { id: 'e2', text: spans[1].text, contextIndex: 0, sourceKey: 'source_1' },
    ]);
    assert.deepEqual(reconstruct(result), before);
    assert.deepEqual(spans, before);
    assert.notEqual(result.evidenceSpans[0], spans[0]);
  });

  it('keeps conflicting source identities distinct in deterministic first-occurrence order', () => {
    const spans = [
      { id: 'e1', text: 'Known page.', ...page },
      { id: 'e2', text: 'Different page under same ref.', ...page, url: 'https://example.org/other' },
      { id: 'e3', text: 'Other capture of same URL.', ...page, sourceRef: 'capture-two' },
      { id: 'e4', text: 'Search observation of same identity.', ...page, observedKind: 'search_result' as const },
      { id: 'e5', text: 'Unknown identity stays exact.', ...page, sourceRef: 'unknown-capture' },
      { id: 'e6', text: 'First source repeated.', ...page },
    ];
    const result = projectWebAuditEvidence(spans);

    assert.deepEqual(result.evidenceSources.map(source => source.sourceKey), ['source_1', 'source_2', 'source_3', 'source_4', 'source_5']);
    assert.deepEqual(result.evidenceSpans.map(span => 'sourceKey' in span ? span.sourceKey : undefined),
      ['source_1', 'source_2', 'source_3', 'source_4', 'source_5', 'source_1']);
    assert.deepEqual(reconstruct(result), spans);
    assert.deepEqual(projectWebAuditEvidence(spans), result);
  });

  it('preserves non-source and partial legacy rows without inventing source metadata', () => {
    const spans: WebAuditEvidenceSpan[] = [
      { id: 'e1', text: 'Legacy context.', contextIndex: 0 },
      { id: 'e2', text: 'Ref only.', sourceRef: 'capture' },
      { id: 'e3', text: 'URL without kind.', sourceRef: page.sourceRef, url: page.url },
      { id: 'e4', text: 'Kind without URL.', sourceRef: page.sourceRef, observedKind: page.observedKind },
      { id: 'e5', text: 'Blank ref remains legacy.', ...page, sourceRef: '' },
      { id: 'e6', text: 'Blank URL remains legacy.', ...page, url: '' },
    ];
    const result = projectWebAuditEvidence(spans);

    assert.deepEqual(result.evidenceSpans, spans);
    assert.deepEqual(result.evidenceSources, []);
    result.evidenceSpans.forEach((span, index) => assert.notEqual(span, spans[index]));
  });

  it('compacts the retained CG shape of 147 exact paragraphs without clipping evidence or changing eIDs', () => {
    const spans = Array.from({ length: 147 }, (_, index) => ({
      id: `e${index + 1}`, text: `Actual shown paragraph ${index}: ` + 'é🌍\\"\n'.repeat(20),
      sourceRef: `capture-${index % 7}`, url: `https://example.org/2026/10/23/article-${index % 7}/` + 'path-segment/'.repeat(8),
      observedKind: 'extracted_page' as const,
    }));
    const result = projectWebAuditEvidence(spans);
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(JSON.stringify(value)));

    assert.equal(result.evidenceSources.length, 7);
    assert.equal(result.evidenceSpans.length, 147);
    assert.deepEqual(reconstruct(result), spans);
    assert(bytes(result) < bytes({ evidenceSpans: spans }) - 15_000);
  });

  it('bounds its table by the existing 200-span inventory and rejects an oversized input without mutation', () => {
    const spans = Array.from({ length: 200 }, (_, index) => ({ id: `e${index + 1}`, text: 'Actual shown text.',
      ...page, sourceRef: `capture-${index}` }));
    const result = projectWebAuditEvidence(spans);

    assert.equal(result.evidenceSources.length, 200);
    assert.equal(result.evidenceSources.at(-1)?.sourceKey, 'source_200');
    assert.deepEqual(reconstruct(result), spans);
    assert.throws(() => projectWebAuditEvidence([...spans, { ...spans[0], id: 'e201' }]),
      (error: unknown) => error instanceof Error && 'code' in error && error.code === 'web_citation_unverified');
    assert.equal(spans.length, 200);
    assert.deepEqual(projectWebAuditEvidence([]), { evidenceSpans: [], evidenceSources: [] });
  });
});

function reconstruct(result: ReturnType<typeof projectWebAuditEvidence>): WebAuditEvidenceSpan[] {
  return result.evidenceSpans.map(span => {
    if (!('sourceKey' in span)) return { ...span };

    const source = result.evidenceSources.find(item => item.sourceKey === span.sourceKey);

    assert(source);

    const { sourceKey: _sourceKey, ...body } = span;
    const { sourceKey: _identity, ...identity } = source;

    return { ...body, ...identity };
  });
}
