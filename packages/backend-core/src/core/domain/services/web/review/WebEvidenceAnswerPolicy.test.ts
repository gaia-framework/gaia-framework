import { AIExecutionFailure } from '../../../errors/AIExecutionFailure.js';
import { expect } from 'chai';
import type { WebFinalCandidateReview } from '../../../ports/services/WebRetrievalService.js';
import { inspectWebEvidenceAnswer, inspectWebEvidenceAnswerForRevision, parseWebEvidenceAnswer } from './WebEvidenceAnswerPolicy.js';
import { webAuditSpans } from './audit/WebAuditSpanPolicy.js';
import { parseWebFinalCandidatePruning, webFinalCandidatePruningData, webFinalCandidateReviewData } from './candidate/WebFinalCandidateReviewPolicy.js';

const url = 'https://www.iana.org/domains/example';
const otherUrl = 'https://example.org/other';
const shown = 'A number of domains such as `example.com` and `example.org` are maintained for documentation purposes.';
const context: WebFinalCandidateReview = {
  unobservedUrls: [], searches: [], sources: [], managedUrls: [url, otherUrl],
  evidence: [
    { sourceRef: 'iana-capture', url, observedKind: 'extracted_page', content: shown },
    { sourceRef: 'other-capture', url: otherUrl, observedKind: 'search_result', content: 'Another actually shown snippet.' },
  ],
  additionalToolContext: ['Completed calculation: 2 + 2 = 4.'],
};
const draft = 'IANA maintains example domains for documentation purposes.';
const spans = webAuditSpans(draft, context);
const block = { draftSpanId: 'd1', evidenceSpanId: 'e1' };
const stop = { reason: 'no_useful_path', detail: 'The shown passage lacks the requested detail.' };
const envelope = (blocks: unknown = [block], extra: object = {}) => JSON.stringify({ kind: 'final', blocks, ...extra });
const reject = (value: string, view = context, selected = spans) => expect(() => parseWebEvidenceAnswer(value, view, selected))
  .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

describe('WebEvidenceAnswerPolicy closed span handles', () => {
  it('diagnoses BY known direct-link source mismatches alongside unresolved witnesses without rendering either', () => {
    const selected = webAuditSpans(`The requested publication date remains unverified.\n\n[Article](<${otherUrl}>)`, context);
    const blocks = [{ draftSpanId: 'd1', evidenceSpanId: null }, { draftSpanId: 'd2', evidenceSpanId: 'e1' }];
    const value = envelope(blocks);

    expect(inspectWebEvidenceAnswerForRevision(value, context, selected)).to.deep.equal({ kind: 'missing_witness', sourceMismatch: true, unobservedQuote: false });
    reject(value, context, selected);

    expect(() => inspectWebEvidenceAnswer(value, context, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const later = webAuditSpans(`${selected.draftSpans.map(span => span.text).join('')}\n\nAnother point.`, context);

    expect(() => inspectWebEvidenceAnswerForRevision(envelope([...blocks, { draftSpanId: 'd3', evidenceSpanId: 'unknown' }]), context, later))
      .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const unread = 'https://example.org/unread';
    const view = { ...context, managedUrls: [...context.managedUrls!, unread] };
    const notShown = webAuditSpans(`The date is unverified.\n\n[Unread](<${unread}>)`, view);

    expect(() => inspectWebEvidenceAnswerForRevision(value, view, notShown)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const missingUnread = envelope([{ draftSpanId: 'd1', evidenceSpanId: null }, { draftSpanId: 'd2', evidenceSpanId: null }]);

    expect(() => inspectWebEvidenceAnswerForRevision(missingUnread, view, notShown)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('keeps cross-block footnote borrowing fail-closed even when the target is a known shown page', () => {
    const selected = webAuditSpans(`A point with a note[^quelle].\n\n[^quelle]: [Other](<${otherUrl}>)`, context);

    expect(selected.draftSpans).to.have.length(2);

    const value = envelope([block, { draftSpanId: 'd2', evidenceSpanId: null }]);

    expect(() => inspectWebEvidenceAnswerForRevision(value, context, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('diagnoses the retained BA mixed flatMap/map span without rendering or assigning another witness', () => {
    const flatMap = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/flatMap';
    const map = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
    const text = `<${flatMap}> Die Methodendokumentation zu map() ([Array.prototype.map()](${map})) beschreibt, dass map() ein neues Array erstellt, das mit den Ergebnissen einer bereitgestellten Funktion gefüllt wird. `;
    const view = { ...context, managedUrls: [flatMap, map], evidence: [
        { sourceRef: 'map-read', url: map, observedKind: 'extracted_page' as const, content: 'Die **`map()`** Methode von Array Instanzen erstellt ein neues Array, das mit den Ergebnissen einer bereitgestellten Funktion gefüllt ist, die auf jedes Element im aufrufenden Array angewendet wird.' },
        { sourceRef: 'flatmap-read', url: flatMap, observedKind: 'extracted_page' as const, content: 'Array.prototype.flatMap()' },
      ] };
    const selected = webAuditSpans(text, view);

    expect(selected.draftSpans).to.have.length(1);
    expect(inspectWebEvidenceAnswerForRevision(envelope(), view, selected)).to.deep.equal({ kind: 'source_mismatch', unobservedQuote: false });
    reject(envelope(), view, selected);

    expect(() => inspectWebEvidenceAnswer(envelope(), view, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const split = webAuditSpans(`Ausgangspunkt: <${flatMap}>\n\nDie Methode [map()](${map}) erstellt ein neues Array.`, view);
    const fixed = envelope([{ draftSpanId: 'd1', evidenceSpanId: 'e2' }, { draftSpanId: 'd2', evidenceSpanId: 'e1' }]);

    expect(parseWebEvidenceAnswer(fixed, view, split).text).to.include(flatMap).and.include(map);
  });

  it('checks every later block, source observation and order before returning a source-mismatch diagnostic', () => {
    const selected = webAuditSpans(`[Other page](<${otherUrl}>)\n\nAnother point.`, context);
    const later = { draftSpanId: 'd2', evidenceSpanId: 'e1' };

    for (const blocks of [[block, { ...later, evidenceSpanId: 'unknown' }], [block, block], [later, block],
    [block, { ...later, extra: true }]]) {
      expect(() => inspectWebEvidenceAnswerForRevision(envelope(blocks), context, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }

    const forged = { ...selected, evidenceSpans: selected.evidenceSpans.map(span => ({ ...span, text: 'Unshown replacement.' })) };

    expect(() => inspectWebEvidenceAnswerForRevision(envelope(), context, forged)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const unread = { ...selected, evidenceSpans: selected.evidenceSpans.filter(span => span.url !== otherUrl) };

    expect(() => inspectWebEvidenceAnswerForRevision(envelope(), context, unread)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    for (const replacement of [{ sourceRef: 'forged-capture' }, { text: 'Hidden or stale target passage.' }]) {
      const stale = { ...selected, evidenceSpans: selected.evidenceSpans.map(span => span.url === otherUrl ? { ...span, ...replacement } : span) };

      expect(() => inspectWebEvidenceAnswerForRevision(envelope(), context, stale)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }

    const navigationOnly = { ...context, evidence: context.evidence.slice(0, 1) };

    expect(() => inspectWebEvidenceAnswerForRevision(envelope(), navigationOnly, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const legacy = envelope([{ draftSpanId: 'd1', evidenceSpanId: 'e3' }]);

    expect(() => inspectWebEvidenceAnswerForRevision(legacy, context, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('retains quotation failure alongside a witnessed source mismatch and still rejects a later unread reference', () => {
    const text = `“${shown.replace('documentation', 'exclusive documentation')}” [Other page](<${otherUrl}>)`;
    const selected = webAuditSpans(text, context);
    const selectedBlocks = selected.draftSpans.map(span => ({ draftSpanId: span.id, evidenceSpanId: 'e1' }));

    expect(inspectWebEvidenceAnswerForRevision(envelope(selectedBlocks), context, selected)).to.deep.equal({ kind: 'source_mismatch', unobservedQuote: true });

    const unread = 'https://example.org/not-read';
    const view = { ...context, managedUrls: [...context.managedUrls!, unread] };
    const linked = webAuditSpans(`${text}\n\n[Later][source]\n\n[source]: ${unread}`, view);
    const blocks = linked.draftSpans.map(span => ({ draftSpanId: span.id, evidenceSpanId: 'e1' }));

    expect(() => inspectWebEvidenceAnswerForRevision(envelope(blocks), view, linked)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('inspects the entire AY-style selected answer for revision without rendering or inferring a missing footer witness', () => {
    const selected = webAuditSpans(`${draft}\n\n[www.iana.org](<${url}>)`, context);
    const value = envelope([block, { draftSpanId: 'd2', evidenceSpanId: null }]);

    expect(inspectWebEvidenceAnswerForRevision(value, context, selected)).to.deep.equal({ kind: 'missing_witness', unobservedQuote: false });
    reject(value, context, selected);

    expect(() => inspectWebEvidenceAnswer(value, context, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const onlyMissing = envelope([{ draftSpanId: 'd2', evidenceSpanId: null }]);

    expect(inspectWebEvidenceAnswerForRevision(onlyMissing, context, selected)).to.deep.equal({ kind: 'missing_witness', unobservedQuote: false });
  });

  it('keeps full-answer reference resolution when an unassigned block contains the cited definition', () => {
    const selected = webAuditSpans(`[Description][source]\n\n[source]: ${otherUrl}`, context);

    expect(selected.draftSpans).to.have.length(2);

    const value = envelope([block, { draftSpanId: 'd2', evidenceSpanId: null }]);

    expect(() => inspectWebEvidenceAnswerForRevision(value, context, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('validates every other handle, order, current passage and resource bound before exposing a missing witness', () => {
    const selected = webAuditSpans(`${draft}\n\nAnother retained span.`, context);

    for (const blocks of [[{ draftSpanId: 'd1', evidenceSpanId: null }, { draftSpanId: 'd2', evidenceSpanId: 'unknown' }],
    [{ draftSpanId: 'unknown', evidenceSpanId: null }], [{ draftSpanId: 'd1', evidenceSpanId: null }, block],
    [{ draftSpanId: 'd2', evidenceSpanId: null }, block], [{ draftSpanId: 'd1', evidenceSpanId: false }]]) {
      expect(() => inspectWebEvidenceAnswerForRevision(envelope(blocks), context, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }

    const value = envelope([block, { draftSpanId: 'd2', evidenceSpanId: null }]);
    const forged = { ...selected, evidenceSpans: selected.evidenceSpans.map(span => ({ ...span, text: 'Unshown replacement.' })) };

    expect(() => inspectWebEvidenceAnswerForRevision(value, context, forged)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const oversized = { ...selected, draftSpans: selected.draftSpans.map(span => ({ ...span, text: 'x'.repeat(32001) })) };

    expect(() => inspectWebEvidenceAnswerForRevision(value, context, oversized)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('retains a separate user-visible quotation failure while reporting an unresolved witness', () => {
    const selected = webAuditSpans(`“${shown.replace('documentation', 'exclusive documentation')}”\n\n[www.iana.org](<${url}>)`, context);
    const value = envelope([block, { draftSpanId: 'd2', evidenceSpanId: null }]);

    expect(inspectWebEvidenceAnswerForRevision(value, context, selected)).to.deep.equal({ kind: 'missing_witness', unobservedQuote: true });
  });

  it('accepts AX terminal headline punctuation without hiding a separately unresolved objective', () => {
    const headline = 'AI Agents Are Logging Into Bank Accounts And Banks Can’t Tell';
    const text = `Forbes published “${headline}.”`;
    const view = { ...context, evidence: [{ ...context.evidence[0], content: `# ${headline}` }] };
    const selected = webAuditSpans(text, view);

    expect(inspectWebEvidenceAnswer(envelope(), view, selected).kind).to.equal('final');

    const data = webFinalCandidateReviewData(view, ['Identify the article. Distinguish event timing.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, text);
    const value = { kind: 'final', blocks: [block], assessment: {
        claims: [{ ...block, publication: null, support: 'supported', basis: { assertedSpanId: 'd1', shownQuote: headline, note: 'The headline is shown.' } }],
        requests: audit.spans.requestSpans.map((span, index) => ({ requestSpanId: span.id, status: index ? 'unresolved' : 'addressed',
          draftSpanIds: index ? [] : ['d1'], basis: index ? 'The answer omits event timing.' : 'The headline identifies the article.' })),
      } };
    const decision = parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, true, () => true);

    expect(decision.kind).to.equal('continue');
    expect(decision).not.to.have.property('correction');
    expect(JSON.stringify(decision)).not.to.include(headline);
  });

  it('routes the AV unclosed German quotation through existing bounded quote correction without publishing it', () => {
    const exact = 'Ein neues Array, bei dem jedes Element das Ergebnis der Callback-Funktion ist.';
    const text = `Die Dokumentation fasst es zusammen: „${exact}`;
    const view = { ...context, evidence: [{ ...context.evidence[0], content: exact }] };
    const selected = webAuditSpans(text, view);

    expect(inspectWebEvidenceAnswer(envelope(), view, selected)).to.deep.equal({ kind: 'unobserved_quote' });
    reject(envelope(), view, selected);

    const data = webFinalCandidateReviewData(view, ['Fasse die Dokumentation zusammen.'], '', true);
    const audit = webFinalCandidatePruningData(data.payload, text);
    const value = { kind: 'final', blocks: [block], assessment: {
        claims: [{ ...block, publication: null, support: 'supported', basis: { assertedSpanId: 'd1', shownQuote: exact, note: 'The words are shown.' } }],
        requests: audit.spans.requestSpans.map(span => ({ requestSpanId: span.id, status: 'addressed', draftSpanIds: ['d1'], basis: 'The documentation is summarized.' })),
      } };
    const parse = (allowed = true, permits = (_name: string) => true) => parseWebFinalCandidatePruning(JSON.stringify(value), data.context, audit.spans, allowed, permits);
    const decision = parse();

    expect(decision.kind).to.equal('continue');
    expect(decision).to.have.property('correction', 'unobserved_quote');
    expect(JSON.stringify(decision)).not.to.include(exact);
    expect(() => parse(false)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    expect(() => parse(true, () => false)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const forged = { ...selected, evidenceSpans: selected.evidenceSpans.map(span => ({ ...span, sourceRef: 'unknown-source' })) };

    expect(() => inspectWebEvidenceAnswer(envelope(), view, forged)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('distinguishes an internal comma or case quotation mismatch without returning its rejected prose', () => {
    const view = { ...context, evidence: [{ ...context.evidence[0], content: 'Published\u00a0October 22, 2026 at 8:00 AM EDT' }] };

    for (const quote of ['Published October 22, 2026, at 8:00 AM EDT', 'published October 22, 2026 at 8:00 AM EDT']) {
      const selected = webAuditSpans(`The header states "${quote}".`, view);

      expect(inspectWebEvidenceAnswer(envelope(), view, selected)).to.deep.equal({ kind: 'unobserved_quote' });
      reject(envelope(), view, selected);
    }

    const selected = webAuditSpans('The header states "Published October 22, 2026 at 8:00 AM EDT".', view);

    expect(inspectWebEvidenceAnswer(envelope(), view, selected).kind).to.equal('final');
  });

  it('validates all later blocks, ordering, source binding and stop fields before exposing a quote-only outcome', () => {
    const view = { ...context, evidence: [{ ...context.evidence[0], content: 'Published October 22, 2026 at 8:00 AM EDT' }, context.evidence[1]] };
    const selected = webAuditSpans('"Published October 22, 2026, at 8:00 AM EDT"\n\nAnother selected claim.', view);
    const later = { draftSpanId: 'd2', evidenceSpanId: 'e1' };

    for (const blocks of [[block, { ...later, evidenceSpanId: 'unknown' }], [block, block], [later, block],
    [block, { ...later, extra: true }]]) {
      expect(() => inspectWebEvidenceAnswer(envelope(blocks), view, selected)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }

    const borrowed = webAuditSpans('"Published October 22, 2026, at 8:00 AM EDT"\n\n[Other source](https://example.org/other)', view);

    expect(() => inspectWebEvidenceAnswer(envelope([block, later]), view, borrowed)).to.throw(AIExecutionFailure);
    expect(() => inspectWebEvidenceAnswer(envelope([block], { kind: 'limitation', stop: { ...stop, reason: 'unknown' } }), view, selected)).to.throw(AIExecutionFailure);

    const changed = { ...selected, evidenceSpans: selected.evidenceSpans.map(span => ({ ...span, text: 'Unobserved replacement.' })) };

    expect(() => inspectWebEvidenceAnswer(envelope(), view, changed)).to.throw(AIExecutionFailure);
  });

  it('renders the retained Z UUID citation through its own selected block witness only once', () => {
    const sourceRef = '0b301259-e750-42d8-ae01-231831c71ddb';
    const canonical = 'https://www.iana.org/help/example-domains';
    const prefix = 'Users are strongly advised against designing applications that depend on the availability of these HTTP services ';
    const text = `${prefix}[${canonical}](${sourceRef}).`;
    const view = { ...context, evidence: [{ ...context.evidence[0], sourceRef, url: canonical }] };
    const selected = webAuditSpans(text, view);

    expect(parseWebEvidenceAnswer(envelope(), view, selected).text).to.equal(`${prefix}[${canonical}](<${canonical}>).`);
  });

  it('renders a standalone handle owned by its selected evidence block', () => {
    const text = 'The documented domains are maintained by IANA [iana-capture].';
    const selected = webAuditSpans(text, context);

    expect(parseWebEvidenceAnswer(envelope(), context, selected).text)
      .to.equal(`The documented domains are maintained by IANA [www.iana.org](<${url}>).`);
  });

  for (const citation of ['[other](other-capture)', '[other-capture]']) {
    it(`rejects cross-block borrowing of ${citation} even when another block witnesses it`, () => {
      const selected = webAuditSpans(`IANA ${citation}. Another snippet.`, context);

      expect(selected.draftSpans).to.have.length(2);
      reject(envelope([block, { draftSpanId: 'd2', evidenceSpanId: 'e2' }]), context, selected);
    });
  }

  it('does not normalize unknown handles using unselected source inventory', () => {
    const text = 'The documented purpose [other-capture] and [unknown-capture].';
    const selected = webAuditSpans(text, context);

    expect(parseWebEvidenceAnswer(envelope(), context, selected).text).to.equal(`${text}\n\n[www.iana.org](<${url}>)`);
  });

  it('rejects a block handle with conflicting source URLs before alias rendering', () => {
    const view = { ...context, evidence: [context.evidence[0], { ...context.evidence[1], sourceRef: 'iana-capture' }] };

    reject(envelope(), view, webAuditSpans('IANA [iana-capture].', view));
  });

  it('renders only selected supported draft spans with server-derived source links', () => {
    const selected = webAuditSpans(`${draft} An unsupported conclusion.`, context);

    expect(parseWebEvidenceAnswer(envelope(), context, selected)).to.deep.equal({ kind: 'final', text: `${draft} \n\n[www.iana.org](<${url}>)` });
  });

  it('restores the selected fact source when the audit drops its separate canonical footer', () => {
    const selected = webAuditSpans(`${draft}\n\n[www.iana.org](<${url}>)`, context);

    expect(selected.draftSpans).to.have.length(2);

    const rendered = parseWebEvidenceAnswer(envelope(), context, selected).text;

    expect(rendered).to.equal(`${selected.draftSpans[0].text}\n\n[www.iana.org](<${url}>)`);
  });

  it('does not restore a dropped source footer when all of that source facts are also dropped', () => {
    const selected = webAuditSpans(`${draft}\n\nAnother actually shown snippet.\n\n[www.iana.org](<${url}>)\n\n[example.org](<${otherUrl}>)`, context);
    const rendered = parseWebEvidenceAnswer(envelope(), context, selected).text;

    expect(rendered).to.include(`[www.iana.org](<${url}>)`).and.not.include(otherUrl);
  });

  it('restores distinct selected sources independently without borrowing an unselected source', () => {
    const selected = webAuditSpans(`${draft}\n\nAnother actually shown snippet.\n\n[www.iana.org](<${url}>)`, context);
    const rendered = parseWebEvidenceAnswer(envelope([block, { draftSpanId: 'd2', evidenceSpanId: 'e2' }]), context, selected).text;

    expect(rendered.endsWith(`[www.iana.org](<${url}>)\n\n[example.org](<${otherUrl}>)`)).to.equal(true);
  });

  it('does not duplicate a retained canonical citation when a redundant footer is dropped', () => {
    const selected = webAuditSpans(`${draft} [IANA](<${url}>)\n\n[www.iana.org](<${url}>)`, context);
    const retained = selected.draftSpans.filter(span => !span.text.trim().startsWith('[www.iana.org]'));
    const rendered = parseWebEvidenceAnswer(envelope(retained.map(span => ({ draftSpanId: span.id, evidenceSpanId: 'e1' }))), context, selected).text;

    expect(rendered.match(/https:\/\/www\.iana\.org\/domains\/example/g)).to.have.length(1);
    expect(rendered).to.include('[IANA]');
  });

  it('never restores managed source links from a context-only selection', () => {
    const selected = webAuditSpans('The completed calculation returned four.', context);
    const contextSpan = selected.evidenceSpans.find(span => span.contextIndex === 0)!;

    reject(envelope([{ draftSpanId: 'd1', evidenceSpanId: contextSpan.id }]), context, selected);
  });

  it('retains thirteen distinct supported points from one shown source without imposing a sentence cap', () => {
    const points = Array.from({ length: 13 }, (_, index) => `The recorded value for point ${index + 1} is ${index + 1}.`);
    const text = points.join('\n\n');
    const view = { ...context, evidence: [{ ...context.evidence[0], content: text }] };
    const selected = webAuditSpans(text, view);

    expect(selected.draftSpans).to.have.length(13);

    const blocks = selected.draftSpans.map((span, index) => ({ draftSpanId: span.id, evidenceSpanId: selected.evidenceSpans[index].id }));
    const result = parseWebEvidenceAnswer(envelope(blocks), view, selected);

    expect(result.text).to.equal(`${selected.draftSpans.map(span => span.text).join('\n\n')}\n\n[www.iana.org](<${url}>)`);

    for (const point of points) expect(result.text).to.include(point);
  });

  it('keeps the independent twelve-source citation bound when thirteen draft spans select distinct sources', () => {
    const evidence = Array.from({ length: 13 }, (_, index) => ({ ...context.evidence[0], sourceRef: `source-${index}`,
      url: `https://example.org/source-${index}`, content: `Supported point ${index + 1}.` }));
    const view = { ...context, managedUrls: evidence.map(passage => passage.url), evidence };
    const selected = webAuditSpans(evidence.map(passage => passage.content).join('\n\n'), view);
    const blocks = selected.draftSpans.map((span, index) => ({ draftSpanId: span.id, evidenceSpanId: selected.evidenceSpans[index].id }));

    reject(envelope(blocks), view, selected);

    const withGap = webAuditSpans([...evidence.map(passage => passage.content), 'A retained span without a selected witness.'].join('\n\n'), view);
    const gapBlocks = withGap.draftSpans.map((span, index) => ({ draftSpanId: span.id,
      evidenceSpanId: index < 13 ? withGap.evidenceSpans[index].id : null }));

    expect(() => inspectWebEvidenceAnswerForRevision(envelope(gapBlocks), view, withGap)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    expect(inspectWebEvidenceAnswerForRevision(envelope([...gapBlocks.slice(0, 12), gapBlocks[13]]), view, withGap).kind).to.equal('missing_witness');
  });

  it('preserves selected Markdown, Unicode, code and ordinary links without model copying', () => {
    const text = `📖 **Documentation**: \`example.com\` and [requested](https://example.net/requested), ${url}`;
    const selected = webAuditSpans(text, context);

    expect(parseWebEvidenceAnswer(envelope(), context, selected).text).to.equal(text.replace(url, `<${url}>`));
  });

  it('resolves protected Markdown larger than the old two-thousand-character limit', () => {
    const text = '```js\n' + 'const value = 1;\n'.repeat(180) + '```';

    expect(parseWebEvidenceAnswer(envelope(), context, webAuditSpans(text, context)).text).to.include(text);
  });

  it('accepts a limitation with the same exact closed handles and a bounded stop', () => {
    expect(parseWebEvidenceAnswer(envelope([block], { kind: 'limitation', stop }), context, spans).kind).to.equal('final');
    reject(envelope([block], { kind: 'limitation' }));
    reject(envelope([block], { stop }));
  });

  for (const invalid of [null, {}, { reason: 'unknown', detail: 'No useful path.' },
    { reason: ['scope_or_limit'], detail: 'No useful path.' }, { reason: 'scope_or_limit', detail: '' },
    { reason: 'scope_or_limit', detail: ' ' }, { reason: 'scope_or_limit', detail: 'x'.repeat(401) },
    { ...stop, extra: 'unchecked' }]) it(`rejects malformed stop ${JSON.stringify(invalid).slice(0, 90)}`, () => {
      reject(envelope([block], { kind: 'limitation', stop: invalid }));
    });

  for (const value of [
    { kind: 'final', answer: draft, citations: [{ sourceRef: 'iana-capture' }] },
    { kind: 'final', blocks: [{ text: draft, sourceRef: 'iana-capture', quote: shown }] },
    { kind: 'final', blocks: [{ ...block, text: 'A new exclusive-purpose claim.' }] },
    { kind: 'final', blocks: [{ ...block, sourceRef: 'iana-capture' }] },
    { kind: 'final', blocks: [{ ...block, quote: shown }] },
    { kind: 'final', blocks: [{ ...block, evidenceSpanId: 'https://www.iana.org/domains/example' }] },
    { kind: 'final', blocks: [{ ...block, draftSpanId: 'd999' }] },
    { kind: 'final', blocks: [{ ...block, evidenceSpanId: 'e999' }] },
    { kind: 'final', blocks: [{ ...block, draftSpanId: 1 }] },
    { kind: 'final', blocks: [{ ...block, evidenceSpanId: ['e1'] }] },
    { kind: 'continue', blocks: [block] },
    { kind: 'final', blocks: [], answer: draft },
    { kind: 'final', blocks: [] },
    { kind: 'final', blocks: [null] },
    { kind: 'final', blocks: Array.from({ length: 13 }, () => block) },
  ]) it(`rejects unknown handles, old text shapes and extras ${JSON.stringify(value).slice(0, 105)}`, () => reject(JSON.stringify(value)));

  it('rechecks selected source text against the exact original projected evidence', () => {
    reject(envelope(), { ...context, evidence: [{ ...context.evidence[0], content: 'A different bounded window.' }] });
    reject(envelope(), { ...context, evidence: [{ ...context.evidence[0], sourceRef: 'another-capture' }] });
    reject(envelope(), { ...context, evidence: [{ ...context.evidence[0], url: otherUrl }] });
  });

  it('does not lend authority from discovery handles or a managed URL inventory alone', () => {
    reject(envelope(), { ...context, evidence: [], sources: [{ sourceRef: 'iana-capture', observedKind: 'extracted_page', links: [] }] });
  });

  it('keeps managed links bound to their own block source even when another block witnesses the other source', () => {
    const text = `IANA [other](${otherUrl}). Another snippet.`;
    const selected = webAuditSpans(text, context);

    reject(envelope([block, { draftSpanId: 'd2', evidenceSpanId: 'e2' }]), context, selected);
  });

  it('rejects a managed link whose capture is omitted from the shown projection', () => {
    const view = { ...context, evidence: [context.evidence[0]] };

    reject(envelope(), view, webAuditSpans(`See ${otherUrl}`, view));
  });

  it('rejects a reference citation borrowed from another source block in the assembled answer', () => {
    const selected = webAuditSpans(`[Claim from B][ref].\n\n[ref]: ${url}`, context);

    reject(envelope([{ draftSpanId: 'd1', evidenceSpanId: 'e2' }, { draftSpanId: 'd2', evidenceSpanId: 'e1' }]), context, selected);
  });

  it('accepts a reference citation whose paragraph and definition belong to the same source', () => {
    const selected = webAuditSpans(`[Claim from A][ref].\n\n[ref]: ${url}`, context);

    expect(parseWebEvidenceAnswer(envelope([block, { draftSpanId: 'd2', evidenceSpanId: 'e1' }]), context, selected).text)
      .to.include('[Claim from A][ref]');
  });

  it('keeps valid independent sources with separately resolved reference definitions', () => {
    const text = `[Claim from A][a].\n\n[Claim from B][b].\n\n[a]: ${url}\n[b]: ${otherUrl}`;
    const selected = webAuditSpans(text, context);
    const blocks = selected.draftSpans.map(span => ({ draftSpanId: span.id,
      evidenceSpanId: span.text.includes('[Claim from B]') || span.text.startsWith('[b]:') ? 'e2' : 'e1' }));

    expect(parseWebEvidenceAnswer(envelope(blocks), context, selected).text).to.include('[Claim from B][b]');
  });

  it('rejects a cross-source footnote citation attributed through an earlier Unicode paragraph', () => {
    const selected = webAuditSpans(`📖 Claim from B[^note].\n\n[^note]: [citation](${url})`, context);

    reject(envelope([{ draftSpanId: 'd1', evidenceSpanId: 'e2' }, { draftSpanId: 'd2', evidenceSpanId: 'e1' }]), context, selected);
  });

  it('preserves mixed actual completed-tool facts using server-generated context handles', () => {
    const text = `${draft} The completed calculation returned four.`;
    const selected = webAuditSpans(text, context);
    const contextSpan = selected.evidenceSpans.find(span => span.contextIndex === 0)!;
    const rendered = parseWebEvidenceAnswer(envelope([block, { draftSpanId: 'd2', evidenceSpanId: contextSpan.id }]), context, selected).text;

    expect(rendered).to.equal(`${draft} \n\nThe completed calculation returned four.\n\n[www.iana.org](<${url}>)`);
  });

  it('does not accept stale context text, context-only answers or managed citations in context blocks', () => {
    const selected = webAuditSpans(draft, context);
    const contextSpan = selected.evidenceSpans.find(span => span.contextIndex === 0)!;
    const contextBlock = { ...block, evidenceSpanId: contextSpan.id };

    reject(envelope([contextBlock]), context, selected);
    reject(envelope([block, contextBlock]), { ...context, additionalToolContext: ['Another calculation.'] }, selected);

    const linked = webAuditSpans(`${draft} [IANA](${url})`, context);

    reject(envelope([block, { draftSpanId: linked.draftSpans.at(-1)!.id, evidenceSpanId: contextSpan.id }]), context, linked);
  });

  it('limits the complete rendered answer including separators between large distinct spans', () => {
    const code = '```\n' + 'x'.repeat(15991) + '\n```';
    const selected = webAuditSpans(`${code}\n\n${code}`, context);

    reject(envelope([block, { draftSpanId: 'd2', evidenceSpanId: 'e1' }]), context, selected);
  });

  it('rejects reversed selected draft spans', () => {
    const selected = webAuditSpans('First sentence. Second sentence.', context);

    reject(envelope([{ draftSpanId: 'd2', evidenceSpanId: 'e1' }, block]), context, selected);
  });

  it('rejects duplicate selected draft spans while allowing omissions in the original order', () => {
    const selected = webAuditSpans('First sentence. Delete this sentence. Last sentence.', context);

    reject(envelope([block, block]), context, selected);

    const text = parseWebEvidenceAnswer(envelope([block, { draftSpanId: 'd3', evidenceSpanId: 'e1' }]), context, selected).text;

    expect(text).to.include('First sentence.').and.include('Last sentence.').and.not.include('Delete this sentence.');
  });

  it('still fails unsafe selected source URLs before rendering', () => {
    const view = { ...context, managedUrls: [], evidence: [{ ...context.evidence[0], url: 'http://127.0.0.1/private' }] };

    reject(envelope(), view, webAuditSpans(draft, view));
  });

  it('does not pretend a real evidence handle proves entailment of a retained unsupported draft claim', () => {
    const text = 'These domains are maintained exclusively for documentation purposes.';

    expect(parseWebEvidenceAnswer(envelope(), context, webAuditSpans(text, context)).text).to.include(text);
  });

  it('rejects the retained J nonverbatim source quote when only the final paragraph carries a citation', () => {
    const source = 'Die **`map()`** Methode von [`Array`](https://example.org/array) Instanzen erstellt ein neues Array, das mit den Ergebnissen einer bereitgestellten Funktion gefüllt ist, die auf jedes Element im aufrufenden Array angewendet wird.';
    const omission = 'Die map() Methode erstellt ein neues Array, das mit den Ergebnissen einer bereitgestellten Funktion gefüllt ist, die auf jedes Element im aufrufenden Array angewendet wird.';
    const view = { ...context, evidence: [{ ...context.evidence[0], content: source }] };
    const selected = webAuditSpans(`Laut der Dokumentation: "${omission}"`, view);

    reject(envelope(), view, selected);
  });

  it('accepts an exact rendered quotation attributed to its shown source without an inline URL', () => {
    const quote = 'The documented method returns a new array containing the result for each input element.';
    const view = { ...context, evidence: [{ ...context.evidence[0], content: `The documented **method** returns a new array containing the result for each input element.` }] };
    const selected = webAuditSpans(`"${quote}"`, view);

    expect(parseWebEvidenceAnswer(envelope(), view, selected).text).to.include(quote);
  });

  it('does not use another selected source to rescue an attributed quote absent from this block’s own source', () => {
    const quote = 'This substantial quotation occurs only in the second shown source passage.';
    const view = { ...context, evidence: [context.evidence[0], { ...context.evidence[1], content: quote }] };
    const selected = webAuditSpans(`"${quote}" Another snippet.`, view);

    reject(envelope([block, { draftSpanId: 'd2', evidenceSpanId: 'e2' }]), view, selected);
  });

  it('checks explicitly attributed legacy-context quotes against only the actual context string', () => {
    const quote = 'A fabricated substantial calculation quotation has no support in this completed tool result.';
    const selected = webAuditSpans(`${draft} "${quote}"`, context);
    const legacy = selected.evidenceSpans.find(span => span.contextIndex === 0)!;

    reject(envelope([block, { draftSpanId: 'd2', evidenceSpanId: legacy.id }]), context, selected);
  });

  it('checks quotes in a later selected footnote-definition block against its own actual source', () => {
    const quote = 'This fabricated substantial footnote quotation does not appear in the shown source.';
    const selected = webAuditSpans(`A claim[^note].\n\n[^note]: "${quote}"`, context);

    reject(envelope([block, { draftSpanId: 'd2', evidenceSpanId: 'e1' }]), context, selected);
  });
});
