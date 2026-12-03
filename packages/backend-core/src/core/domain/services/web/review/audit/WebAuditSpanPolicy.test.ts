import { AIExecutionFailure } from '../../../../errors/AIExecutionFailure.js';
import { expect } from 'chai';
import { webAuditSpans } from './WebAuditSpanPolicy.js';
import { validateWebAuditAssessment } from './WebAuditAssessmentPolicy.js';

const evidence = [{ sourceRef: 'capture', url: 'https://example.org/page', observedKind: 'extracted_page' as const,
  content: 'First actual paragraph.\n\nSecond actual paragraph.' }];

describe('WebAuditSpanPolicy', () => {
  it('preserves every draft byte across Unicode sentences, paragraphs and CRLF separators', () => {
    const draft = '  📖 Café documentation. Another sentence.\r\n\r\nA final paragraph.\r\n';
    const result = webAuditSpans(draft, { evidence });

    expect(result.draftSpans.map(span => span.text).join('')).to.equal(draft);
    expect(result.draftSpans.map(span => span.text.trim())).to.deep.equal(['📖 Café documentation.', 'Another sentence.', 'A final paragraph.']);
    expect(result.draftSpans.map(span => span.id)).to.deep.equal(['d1', 'd2', 'd3']);
  });

  for (const draft of [
    '```js\n' + 'const x = 1;\n'.repeat(200) + '```',
    '| Heading | Other |\n| --- | --- |\n| First. Second. | Third. Fourth. |',
    '> First sentence. Another sentence.',
  ]) it(`keeps protected top-level Markdown whole: ${draft.slice(0, 35)}`, () => {
    expect(webAuditSpans(draft, { evidence }).draftSpans).to.deep.equal([{ id: 'd1', text: draft }]);
  });

  it('allows separate list claims to retain their own source witnesses', () => {
    const map = '- `map()` creates an array of callback results. [MDN](https://example.org/map)\n';
    const filter = '- `filter()` selects elements passing a test. [MDN](https://example.org/filter)';
    const result = webAuditSpans(map + filter, { evidence: [
      { ...evidence[0], sourceRef: 'map', url: 'https://example.org/map', content: 'map creates an array of callback results.' },
      { ...evidence[0], sourceRef: 'filter', url: 'https://example.org/filter', content: 'filter selects elements passing a test.' },
    ] });

    expect(result.draftSpans).to.deep.equal([{ id: 'd1', text: map }, { id: 'd2', text: filter }]);
    const blocks = [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }, { draftSpanId: 'd2', evidenceSpanId: 'e2' }];
    const value = { kind: 'final', blocks, assessment: {
      claims: blocks.map(block => ({ ...block, support: 'supported', publication: null,
        basis: { assertedSpanId: block.draftSpanId, note: 'The selected passage supports this list item.' } })), requests: [],
    } };

    expect(validateWebAuditAssessment(value, result, [])).to.equal('accepted');
    const unsupported = { ...value, assessment: { ...value.assessment,
      claims: value.assessment.claims.map((claim, index) => index ? { ...claim, support: 'broader_than_evidence' } : claim),
    } };

    expect(validateWebAuditAssessment(unsupported, result, [])).to.equal('needsRevision');
  });

  it('keeps nested conditions, code and paragraphs inside their owning list item', () => {
    const first = '3. First claim. Another sentence.\r\n\r\n   Only under this condition:\r\n   - Nested requirement.\r\n\r\n   ```js\r\n   run();\r\n   ```\r\n\r\n';
    const second = '4. A separate claim.\r\n';
    const draft = first + second;

    expect(webAuditSpans(draft, { evidence }).draftSpans).to.deep.equal([
      { id: 'd1', text: first }, { id: 'd2', text: second },
    ]);
  });

  it('retains list markers, blank lines and surrounding Markdown exactly', () => {
    const draft = 'Introduction.\n\n- [x] Café 🌍.\n\n- [ ] Second item.\n\nConclusion.';
    const result = webAuditSpans(draft, { evidence });

    expect(result.draftSpans.map(span => span.text).join('')).to.equal(draft);
    expect(result.draftSpans.map(span => span.text)).to.deep.equal([
      'Introduction.\n\n', '- [x] Café 🌍.\n\n', '- [ ] Second item.\n\n', 'Conclusion.',
    ]);
  });

  it('does not split sentence-looking punctuation inside inline Markdown', () => {
    const draft = '**First sentence. Another sentence.** Last sentence.';
    const result = webAuditSpans(draft, { evidence });

    expect(result.draftSpans[0].text).to.include('**First sentence. Another sentence.**');
    expect(result.draftSpans.map(span => span.text).join('')).to.equal(draft);
  });

  it('keeps the CD example label and immediately following code as one exact auditable span', () => {
    const example = 'Beispiel:\n```javascript\nconst array = [1, 4, 9, 16];\nconst mapped = array.map((x) => x * 2);\nconsole.log(mapped); // [2, 8, 18, 32]\n```';
    const draft = `${example}\n\nQuelle: [MDN](https://example.org/page)`;

    expect(webAuditSpans(draft, { evidence }).draftSpans).to.deep.equal([
      { id: 'd1', text: `${example}\n\n` }, { id: 'd2', text: 'Quelle: [MDN](https://example.org/page)' },
    ]);
  });

  it('groups only the paragraph final sentence with code while preserving Unicode, CRLF and earlier pruning boundaries', () => {
    const first = '  📖 Café documentation. ';
    const second = 'A separate supported sentence. ';
    const example = 'Ein Beispiel:\r\n\r\n~~~ts\r\nconsole.log("Café 🌍");\r\n~~~\r\n\r\n';
    const draft = `${first}${second}${example}A final paragraph.`;
    const result = webAuditSpans(draft, { evidence });

    expect(result.draftSpans).to.deep.equal([
      { id: 'd1', text: first }, { id: 'd2', text: second }, { id: 'd3', text: example }, { id: 'd4', text: 'A final paragraph.' },
    ]);
    expect(result.draftSpans.map(span => span.text).join('')).to.equal(draft);
    expect(webAuditSpans(draft, { evidence })).to.deep.equal(result);
  });

  it('does not attach code across another Markdown node or extend grouping to headings and consecutive code blocks', () => {
    const code = '```js\nconst result = 2;\n```';

    for (const middle of ['---', '<!-- separate node -->', '- A list item.', '> A block quote.', '[source]: https://example.org/page']) {
      const draft = `Example:\n\n${middle}\n\n${code}`;
      const result = webAuditSpans(draft, { evidence });

      expect(result.draftSpans.at(-1)?.text).to.equal(code);
      expect(result.draftSpans.map(span => span.text).join('')).to.equal(draft);
    }

    const heading = `# Example\n\n${code}`;

    expect(webAuditSpans(heading, { evidence }).draftSpans).to.have.length(2);

    const consecutive = `Example:\n\n${code}\n\n${code}`;

    expect(webAuditSpans(consecutive, { evidence }).draftSpans).to.deep.equal([
      { id: 'd1', text: `Example:\n\n${code}\n\n` }, { id: 'd2', text: code },
    ]);
  });

  it('keeps a substantive preface inside the combined claim and never grants it code evidence or a null-witness exemption', () => {
    const draft = 'This never changes the input array.\n\n```js\nconst mapped = array.map((x) => x * 2);\n```';
    const result = webAuditSpans(draft, { evidence: [{ ...evidence[0], content: 'const mapped = array.map((x) => x * 2);' }] });

    expect(result.draftSpans).to.deep.equal([{ id: 'd1', text: draft }]);

    const value = { kind: 'final', blocks: [{ draftSpanId: 'd1', evidenceSpanId: 'e1' }], assessment: {
        claims: [{ draftSpanId: 'd1', evidenceSpanId: 'e1', support: 'broader_than_evidence', publication: null,
          basis: { assertedSpanId: 'd1', note: 'The code does not establish the complete input-mutation guarantee.' } }], requests: [],
      } };
    // The explicit semantic negative remains necessary; structural grouping is not an entailment classifier.
    expect(validateWebAuditAssessment(value, result, [])).to.equal('needsRevision');

    const missing = { ...value, blocks: [{ draftSpanId: 'd1', evidenceSpanId: null }], assessment: { ...value.assessment,
        claims: [{ ...value.assessment.claims[0], evidenceSpanId: null, support: 'supported' }],
      } };

    expect(validateWebAuditAssessment(missing, result, [])).to.equal('needsRevision');
    expect(() => validateWebAuditAssessment({ ...value, blocks: [{ draftSpanId: 'd1', evidenceSpanId: 'invented' }] }, result, []))
      .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('keeps a multi-sentence prose quotation whole while allowing surrounding sentences to be omitted', () => {
    const quote = '"This is an entirely invented first quotation sentence with enough words. This is another entirely invented quotation sentence with enough words."';
    const draft = `A supported introduction. ${quote} An unsupported conclusion.`;
    const result = webAuditSpans(draft, { evidence });

    expect(result.draftSpans).to.have.length(3);
    expect(result.draftSpans[1].text.trim()).to.equal(quote);
    expect(result.draftSpans.map(span => span.text).join('')).to.equal(draft);
  });

  it('retains cross-node quotations and the conservative end boundary of decoded text nodes', () => {
    const quote = '“A substantial first sentence quotes **formatted text. Another formatted sentence.** '
      + 'It includes `"inline code"` and &amp; decoded text. A final quoted sentence.”';
    const draft = `A separate introduction. ${quote} A separate conclusion.`;
    const literal = webAuditSpans(draft.replace('&amp;', 'ordinary'), { evidence });

    expect(literal.draftSpans.map(span => span.text.trim())).to.deep.equal([
      'A separate introduction.', quote.replace('&amp;', 'ordinary'), 'A separate conclusion.',
    ]);

    const result = webAuditSpans(draft, { evidence });

    expect(result.draftSpans.map(span => span.text.trim())).to.deep.equal([
      'A separate introduction.', `${quote} A separate conclusion.`,
    ]);
    expect(result.draftSpans.map(span => span.text).join('')).to.equal(draft);
  });

  it('keeps German quotations together across formatted prose while preserving surrounding pruning boundaries', () => {
    for (const close of ['“', '”']) {
      const quote = `„Die Methode erstellt für **jedes Element** einen neuen Wert. Die ursprüngliche Sammlung bleibt unverändert.${close}`;
      const draft = `Eine Einleitung. ${quote} Ein unabhängiger Schluss.`;
      const result = webAuditSpans(draft, { evidence });

      expect(result.draftSpans.map(span => span.text.trim())).to.deep.equal([
        'Eine Einleitung.', quote, 'Ein unabhängiger Schluss.',
      ]);
      expect(result.draftSpans.map(span => span.text).join('')).to.equal(draft);
    }
  });

  for (const delimiters of [['“', '”'], ['„', '“'], ['„', '”'], ['&#8222;', '&#8220;'], ['&quot;', '&quot;'], ['&#34;', '&#34;']]) {
    it(`preserves decoded multi-sentence quote boundaries ${delimiters.join(' / ')}`, () => {
      const draft = `${delimiters[0]}This substantial first quotation sentence has enough words. This substantial second quotation sentence also has enough words.${delimiters[1]}`;

      expect(webAuditSpans(draft, { evidence }).draftSpans).to.deep.equal([{ id: 'd1', text: draft }]);
    });
  }

  it('supplies stable exact evidence slices without adding ellipses or separators', () => {
    const result = webAuditSpans('Draft.', { evidence });

    expect(result.evidenceSpans.map(span => span.text).join('')).to.equal(evidence[0].content);
    expect(result.evidenceSpans).to.deep.equal([
      { id: 'e1', sourceRef: 'capture', url: evidence[0].url, observedKind: 'extracted_page', text: 'First actual paragraph.\n\n' },
      { id: 'e2', sourceRef: 'capture', url: evidence[0].url, observedKind: 'extracted_page', text: 'Second actual paragraph.' },
    ]);
    expect(webAuditSpans('Draft.', { evidence })).to.deep.equal(result);
  });

  it('does not offer an IANA-style trailing whitespace fragment as an evidence witness', () => {
    const content = 'A number of domains such as `example.com` are maintained for documentation purposes.\n\n ';
    const result = webAuditSpans('Documentation purpose.', { evidence: [{ ...evidence[0], content }] });

    expect(result.evidenceSpans).to.deep.equal([
      { id: 'e1', sourceRef: 'capture', url: evidence[0].url, observedKind: 'extracted_page', text: content.slice(0, -1) },
    ]);
  });

  it('omits only blank chunks across long whitespace runs without spending meaningful evidence handles', () => {
    const first = 'First actual paragraph.\n\n';
    const last = '  Last actual paragraph. \t';
    const content = first + '\n \t\r\n'.repeat(250) + ' \t'.repeat(2000) + '\n\n' + last;
    const result = webAuditSpans('Draft.', { evidence: [{ ...evidence[0], content }] });

    expect(result.evidenceSpans).to.deep.equal([
      { id: 'e1', sourceRef: 'capture', url: evidence[0].url, observedKind: 'extracted_page', text: first },
      { id: 'e2', sourceRef: 'capture', url: evidence[0].url, observedKind: 'extracted_page', text: last },
    ]);
    expect(webAuditSpans('Draft.', { evidence: [{ ...evidence[0], content }] })).to.deep.equal(result);
  });

  it('preserves meaningful chunk whitespace, source identities and context indices while skipping blank tool context', () => {
    const managed = { ...evidence[0], content: '  Actually shown source. \t\n\n\u00a0' };
    const context = { evidence: [managed, { ...managed, sourceRef: 'other', url: 'https://example.org/other' }],
      additionalToolContext: [' \t\r\n\u00a0', '  Calculation: 4.\n\n' + ' '.repeat(1501) + '\n\n  Next fact. \t'] };
    const result = webAuditSpans('Draft.', context);

    expect(result.evidenceSpans).to.deep.equal([
      { id: 'e1', sourceRef: 'capture', url: managed.url, observedKind: 'extracted_page', text: '  Actually shown source. \t\n\n' },
      { id: 'e2', sourceRef: 'other', url: 'https://example.org/other', observedKind: 'extracted_page', text: '  Actually shown source. \t\n\n' },
      { id: 'e3', contextIndex: 1, text: '  Calculation: 4.\n\n' },
      { id: 'e4', contextIndex: 1, text: '  Next fact. \t' },
    ]);
    expect(result.evidenceSpans.every(span => Boolean(span.text.trim()))).to.equal(true);
    expect(webAuditSpans('Draft.', context)).to.deep.equal(result);
  });

  it('bounds long physical evidence chunks in UTF-16 without splitting a surrogate pair', () => {
    const content = 'x'.repeat(1499) + '🌍'.repeat(900) + '\nA final line.';
    const result = webAuditSpans('Draft.', { evidence: [{ ...evidence[0], content }] });

    expect(result.evidenceSpans.map(span => span.text).join('')).to.equal(content);

    for (const span of result.evidenceSpans) {
      expect(span.text.length).to.be.at.most(1500);
      expect(content).to.include(span.text);
      expect(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u.test(span.text)).to.equal(false);
    }
  });

  it('keeps separate source and completed-tool projections with their actual identities', () => {
    const result = webAuditSpans('Draft.', { evidence, additionalToolContext: ['Calculation: 4.\n\nNext fact.'] });

    expect(result.evidenceSpans.slice(2)).to.deep.equal([
      { id: 'e3', contextIndex: 0, text: 'Calculation: 4.\n\n' },
      { id: 'e4', contextIndex: 0, text: 'Next fact.' },
    ]);
  });

  it('fails rather than silently truncating an oversized draft or evidence projection', () => {
    for (const value of [' ', 'x'.repeat(32001), 'A sentence. '.repeat(201), '- A list claim.\n'.repeat(201)]) {
      expect(() => webAuditSpans(value, { evidence })).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }

    expect(() => webAuditSpans('Draft.', { evidence: [{ ...evidence[0], content: 'x'.repeat(24001) }] }))
      .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('fails rather than discarding shown paragraphs when the evidence handle bound is exceeded', () => {
    expect(() => webAuditSpans('Draft.', { evidence: [{ ...evidence[0], content: 'A.\n\n'.repeat(201) }] }))
      .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });
});
