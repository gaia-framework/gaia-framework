import { AIExecutionFailure } from '../../../errors/AIExecutionFailure.js';
import { expect } from 'chai';
import type { WebCitationCorrection, WebFinalCandidateReview } from '../../../ports/services/WebRetrievalService.js';
import { parseGroundedWebAnswer, inspectGroundedWebAnswerForRevision, inspectGroundedWebAnswerProjectionForRevision,
  parseWebReviewJson, hasWebReviewJsonSyntaxError } from './WebGroundingReviewPolicy.js';
import { extractCitedWebUrls } from '../evidence/WebCitationPolicy.js';
import { webAuditSpans } from './audit/WebAuditSpanPolicy.js';
import { parseWebEvidenceAnswer } from './WebEvidenceAnswerPolicy.js';

const firstUrl = 'https://example.org/first';
const secondUrl = 'https://example.org/second';
const evidence: WebCitationCorrection['evidence'] = [
  { sourceRef: 'capture-one', url: firstUrl, observedKind: 'extracted_page', content: 'Document 41 describes café storage.' },
  { sourceRef: 'capture-two', url: secondUrl, observedKind: 'search_result', content: 'Document 42 describes networking.' },
];
const firstWitness = { sourceRef: 'capture-one' };
const secondWitness = { sourceRef: 'capture-two' };
const answer = `Details [first](${firstUrl}) and [second](${secondUrl}).`;
const envelope = (citations: unknown, text = answer) => JSON.stringify({ answer: text, citations });

describe('WebGroundingReviewPolicy', () => {
  it('projects only the validated authored body before server citation paragraphs without changing public rendering', () => {
    const body = 'Document 41 describes café storage.\n\nDocument 42 describes networking.';
    const text = envelope([firstWitness, secondWitness], body);
    const before = structuredClone(evidence);
    const rendered = `${body}\n\n[example.org](<${firstUrl}>)\n\n[example.org](<${secondUrl}>)`;

    expect(inspectGroundedWebAnswerProjectionForRevision(text, evidence)).to.deep.equal({
      kind: 'final', authoredText: body, renderedText: rendered,
    });
    expect(parseGroundedWebAnswer(text, evidence)).to.equal(rendered);
    expect(inspectGroundedWebAnswerForRevision(text, evidence)).to.deep.equal({ kind: 'final', text: rendered });
    expect(evidence).to.deep.equal(before);
  });

  it('retains every model-written citation paragraph while deferring only missing server links', () => {
    const body = `Document 41 describes café storage.\n\n[example.org](<${firstUrl}>)`;
    const result = inspectGroundedWebAnswerProjectionForRevision(envelope([firstWitness, secondWitness], body), evidence);

    expect(result).to.deep.equal({ kind: 'final', authoredText: body,
      renderedText: `${body}\n\n[example.org](<${secondUrl}>)` });
  });

  it('appends only actual retained source witnesses after pruning the projected body', () => {
    const body = 'Document 41 describes café storage.\n\nDocument 42 describes networking.';
    const projection = inspectGroundedWebAnswerProjectionForRevision(envelope([firstWitness, secondWitness], body), evidence);

    if (projection.kind !== 'final') throw new Error('Expected a fully validated authored projection');

    const view: WebFinalCandidateReview = { unobservedUrls: [], managedUrls: [firstUrl, secondUrl], searches: [], sources: [], evidence };
    const spans = webAuditSpans(projection.authoredText, view);

    expect(spans.draftSpans).to.have.length(2);

    const result = parseWebEvidenceAnswer(JSON.stringify({ kind: 'final', blocks: [{
        draftSpanId: spans.draftSpans[0].id,
        evidenceSpanId: spans.evidenceSpans.find(passage => passage.sourceRef === firstWitness.sourceRef)!.id,
      }] }), view, spans);

    expect(result.kind).to.equal('final');
    expect(result.text).to.equal(`${spans.draftSpans[0].text}\n\n[example.org](<${firstUrl}>)`);
    expect([...extractCitedWebUrls(result.text)]).to.deep.equal([firstUrl]);
    expect(result.text).not.to.include(secondUrl).and.not.to.include('Document 42');
  });

  it('normalizes witnessed bare URLs and source handles in the body before projecting it', () => {
    for (const [body, expected] of [
      [`Document 41: ${firstUrl}`, `Document 41: <${firstUrl}>`],
      ['Document 41 [capture-one].', `Document 41 [example.org](<${firstUrl}>).`],
      ['Document 41 [details](<capture-one>).', `Document 41 [details](<${firstUrl}>).`],
    ]) {
      expect(inspectGroundedWebAnswerProjectionForRevision(envelope([firstWitness, secondWitness], body), evidence))
        .to.deep.equal({ kind: 'final', authoredText: expected, renderedText: `${expected}\n\n[example.org](<${secondUrl}>)` });
    }
  });

  it('retains full reference resolution and ordinary links without reclassifying authored footer-shaped text', () => {
    const body = `See [first][source].\n\n[source]: ${firstUrl}\n\n[ordinary](https://ordinary.example/)`;

    expect(inspectGroundedWebAnswerProjectionForRevision(envelope([firstWitness, secondWitness], body), evidence))
      .to.deep.equal({ kind: 'final', authoredText: body, renderedText: `${body}\n\n[example.org](<${secondUrl}>)` });

    const fullyCited = envelope([firstWitness, secondWitness], answer);

    expect(inspectGroundedWebAnswerProjectionForRevision(fullyCited, evidence))
      .to.deep.equal({ kind: 'final', authoredText: answer, renderedText: answer });
  });

  it('exposes neither body nor display projection for missing witnesses and rejects later unshown or malformed sources', () => {
    const missing = envelope([secondWitness]);

    expect(inspectGroundedWebAnswerProjectionForRevision(missing, evidence)).to.deep.equal({ kind: 'missing_citation_witness' });
    expect(() => parseGroundedWebAnswer(missing, evidence)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    const unread = 'https://example.org/unshown';

    for (const text of [envelope([secondWitness, { sourceRef: 'unknown' }]),
    envelope([secondWitness], `${answer} [Later](<${unread}>)`),
    envelope([firstWitness, secondWitness, { sourceRef: null }]),
    JSON.stringify({ answer: 'Body.', citations: [firstWitness], authoredText: 'Injected.' })]) {
      expect(() => inspectGroundedWebAnswerProjectionForRevision(text, evidence, [firstUrl, secondUrl, unread]))
        .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }

    const limitation = envelope([], 'The shown passages do not establish the requested date.');

    expect(inspectGroundedWebAnswerProjectionForRevision(limitation, evidence, [], true))
      .to.deep.equal({ kind: 'missing_citation_witness' });
  });

  it('exposes an explicitly opted-in citationless limitation only as a nonrenderable witness gap', () => {
    const text = envelope([], 'The supplied passages do not establish the requested publication date.');

    expect(inspectGroundedWebAnswerForRevision(text, evidence, [], true)).to.deep.equal({ kind: 'missing_citation_witness' });
    expect(() => parseGroundedWebAnswer(text, evidence)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    expect(() => inspectGroundedWebAnswerForRevision(text, evidence)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    for (const malformed of [JSON.stringify({ answer: 'Gap.', citations: [], extra: true }),
    envelope([firstWitness, { sourceRef: 'unknown' }]), envelope([], 'x'.repeat(32001)), envelope('not-an-array')]) {
      expect(() => inspectGroundedWebAnswerForRevision(malformed, evidence, [], true)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }

    const unread = 'https://example.org/unread';

    expect(() => inspectGroundedWebAnswerForRevision(envelope([], `${answer} [Unread](<${unread}>)`), evidence,
      [firstUrl, secondUrl, unread], true)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    expect(() => inspectGroundedWebAnswerForRevision(text, [], [], true)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('diagnoses the BD shown starting URL missing from selected witnesses without rendering or changing the response', () => {
    const text = envelope([secondWitness]);
    const before = JSON.stringify(evidence);

    expect(inspectGroundedWebAnswerForRevision(text, evidence)).to.deep.equal({ kind: 'missing_citation_witness' });
    expect(() => parseGroundedWebAnswer(text, evidence)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    expect(JSON.stringify(evidence)).to.equal(before);
    expect(text).to.equal(envelope([secondWitness]));

    const correct = envelope([firstWitness, secondWitness]);

    expect(inspectGroundedWebAnswerForRevision(correct, evidence)).to.deep.equal({ kind: 'final', text: parseGroundedWebAnswer(correct, evidence) });
  });

  it('validates every supplied witness and its shape before diagnosing a missing citation witness', () => {
    for (const citations of [[secondWitness, { sourceRef: 'unknown' }], [secondWitness, { sourceRef: 'capture-one', extra: true }],
    [secondWitness, null], [secondWitness, { sourceRef: 1 }], [], Array(13).fill(secondWitness)]) {
      expect(() => inspectGroundedWebAnswerForRevision(envelope(citations), evidence)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }

    const conflict = [...evidence, { ...evidence[0], sourceRef: secondWitness.sourceRef }];

    expect(() => inspectGroundedWebAnswerForRevision(envelope([secondWitness]), conflict)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('checks later managed URLs and never borrows an unshown, blank or conflicting target passage', () => {
    const unread = 'https://example.org/not-shown';
    const laterUrl = envelope([secondWitness], `${answer} [Later](<${unread}>)`);

    expect(() => inspectGroundedWebAnswerForRevision(laterUrl, evidence, [firstUrl, secondUrl, unread])).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');

    for (const passages of [evidence.slice(1), [{ ...evidence[0], content: '   ' }, evidence[1]],
    [{ ...evidence[0], sourceRef: 'x'.repeat(201) }, evidence[1]],
    [...evidence, { ...evidence[0], url: unread }]]) {
      expect(() => inspectGroundedWebAnswerForRevision(envelope([secondWitness]), passages, [firstUrl])).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }
  });

  it('keeps full Markdown reference resolution and ordinary external-link behavior during revision inspection', () => {
    const ordinary = 'https://ordinary.example/';
    const referenced = envelope([secondWitness], `[Starting page][start] and [ordinary](<${ordinary}>).\n\n[start]: ${firstUrl}`);

    expect(inspectGroundedWebAnswerForRevision(referenced, evidence)).to.deep.equal({ kind: 'missing_citation_witness' });

    const text = `Ordinary [link](<${ordinary}>) and code \`${firstUrl}\`.`;
    const correct = envelope([secondWitness], text);

    expect(inspectGroundedWebAnswerForRevision(correct, evidence)).to.deep.equal({ kind: 'final', text: parseGroundedWebAnswer(correct, evidence) });
  });

  it('preserves strict envelope, duplicate-key and resource bounds before producing revision diagnostics', () => {
    for (const text of [JSON.stringify({ answer, citations: [secondWitness], extra: true }),
    envelope([secondWitness], 'x'.repeat(32001)), '{"answer":"x","answer":"y","citations":[{"sourceRef":"capture-two"}]}',
      '{', ' '.repeat(48001)]) {
      expect(() => inspectGroundedWebAnswerForRevision(text, evidence)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }
  });

  it('rejects repeated raw object keys including escaped aliases at every nesting level', () => {
    for (const text of ['{"d1":1,"d1":2}', '{"claims":{"d1":1,"d\\u0031":2}}',
      '{"claims":[{"support":"not_shown","support":"supported"}]}']) {
      for (const wrapped of [text, '```json\n' + text + '\n```']) {
        expect(() => parseWebReviewJson(wrapped)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
        expect(hasWebReviewJsonSyntaxError(wrapped)).to.equal(false);
      }
    }
  });

  it('preserves valid nested JSON and punctuation or escaped quotes inside string values', () => {
    const value = { rows: [{ d1: 'a { brace, comma } and "quote"' }, { d1: 'same key in another object' }],
      empty: {}, nested: [[], { value: null, number: 1 }], unicode: '\u00e9' };

    expect(parseWebReviewJson(JSON.stringify(value))).to.deep.equal(value);
    expect(hasWebReviewJsonSyntaxError('{"unfinished":')).to.equal(true);
  });

  it('normalizes the retained Z UUID destination without appending a duplicate canonical citation', () => {
    const sourceRef = '0b301259-e750-42d8-ae01-231831c71ddb';
    const url = 'https://www.iana.org/help/example-domains';
    const passages: WebCitationCorrection['evidence'] = [{ ...evidence[0], sourceRef, url }];
    const prefix = 'Users are strongly advised against designing applications that depend on the availability of these HTTP services ';
    const rendered = parseGroundedWebAnswer(envelope([{ sourceRef }], `${prefix}[${url}](${sourceRef}).`), passages);

    expect(rendered).to.equal(`${prefix}[${url}](<${url}>).`);
    expect([...extractCitedWebUrls(rendered)]).to.deep.equal([url]);
    expect(rendered).not.to.include(sourceRef).and.not.to.include('\n\n');
  });

  it('renders a standalone selected source handle as a clickable canonical citation', () => {
    const rendered = parseGroundedWebAnswer(envelope([firstWitness], 'Document 41 is described here [capture-one].'), evidence);

    expect(rendered).to.equal(`Document 41 is described here [example.org](<${firstUrl}>).`);
    expect([...extractCitedWebUrls(rendered)]).to.deep.equal([firstUrl]);
  });

  it('preserves unknown inline and standalone handles without granting their source authority', () => {
    const text = 'Unknown [source](unrecorded-capture) and [unrecorded-capture].';

    expect(parseGroundedWebAnswer(envelope([firstWitness], text), evidence))
      .to.equal(`${text}\n\n[example.org](<${firstUrl}>)`);
  });

  it('rejects a selected handle ambiguously witnessed by different source URLs before normalization', () => {
    const passages: WebCitationCorrection['evidence'] = [evidence[0], { ...evidence[1], sourceRef: firstWitness.sourceRef }];

    expect(() => parseGroundedWebAnswer(envelope([firstWitness], 'See [capture-one].'), passages))
      .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('renders a witnessed bare citation from the retained Gemini recovery as a portable Markdown link', () => {
    const url = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
    const passages: WebCitationCorrection['evidence'] = [{ ...evidence[0], url }];
    const text = `Die gelesene Seite beschreibt map.\n\n${url}`;
    const rendered = parseGroundedWebAnswer(envelope([firstWitness], text), passages);

    expect(rendered).to.equal(`Die gelesene Seite beschreibt map.\n\n<${url}>`);
    expect([...extractCitedWebUrls(rendered)]).to.deep.equal([url]);
    expect(passages[0].url).to.equal(url);
  });

  it('formats witnessed bare citations while preserving code and ordinary links byte for byte', () => {
    const ordinary = 'https://example.net/requested';
    const text = `📖 ${firstUrl}\n\nCode: \`${firstUrl}\`. Ordinary: ${ordinary}`;
    const rendered = parseGroundedWebAnswer(envelope([firstWitness], text), evidence);

    expect(rendered).to.equal(`📖 <${firstUrl}>\n\nCode: \`${firstUrl}\`. Ordinary: ${ordinary}`);
    expect([...extractCitedWebUrls(rendered)]).to.deep.equal([firstUrl, ordinary]);
  });

  it('requires citation authority before formatting a bare managed URL', () => {
    expect(() => parseGroundedWebAnswer(envelope([firstWitness], `Details ${secondUrl}`), evidence))
      .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('requires an authorized source witness for every managed URL in the reviewed answer', () => {
    expect(parseGroundedWebAnswer(envelope([firstWitness, secondWitness]), evidence)).to.equal(answer);
    expect(() => parseGroundedWebAnswer(envelope([firstWitness]), evidence)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('rejects a managed citation omitted from the shown evidence despite another valid witness', () => {
    const omitted = 'https://example.org/unshown-managed-capture';
    const text = `Details [unshown](${omitted}).`;

    expect(() => parseGroundedWebAnswer(envelope([firstWitness], text), evidence, [firstUrl, secondUrl, omitted]))
      .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('preserves permitted ordinary links alongside the complete managed URL inventory', () => {
    const text = `Details [first](${firstUrl}) and [ordinary](https://example.net/requested).`;

    expect(parseGroundedWebAnswer(envelope([firstWitness], text), evidence, [firstUrl, secondUrl])).to.equal(text);
  });

  it('deduplicates selected source references while retaining cited URL coverage', () => {
    const text = `Details [first](${firstUrl}).`;

    expect(parseGroundedWebAnswer(envelope([firstWitness, firstWitness, secondWitness], text), evidence))
      .to.equal(`${text}\n\n[example.org](<${secondUrl}>)`);
    expect(() => parseGroundedWebAnswer(envelope([secondWitness], text), evidence)).to.throw(AIExecutionFailure);
  });

  for (const text of [
    'The shown IANA excerpt identifies the registry entry, but does not establish the requested RFC relationship.',
    'Die gezeigten Auszüge belegen keine Änderungen im angefragten Zeitraum. Eine verlässliche Zusammenfassung ist damit nicht möglich.',
  ]) {
    it(`renders authoritative witness links when a reviewed answer omits URLs: ${text}`, () => {
      const rendered = parseGroundedWebAnswer(envelope([firstWitness, firstWitness, secondWitness], text), evidence);

      expect(rendered).to.equal(`${text}\n\n[example.org](<${firstUrl}>)\n\n[example.org](<${secondUrl}>)`);
      expect([...extractCitedWebUrls(rendered)]).to.deep.equal([firstUrl, secondUrl]);
    });
  }

  for (const count of [2, 3]) {
    it(`renders ${count} missing citation URLs as independently witnessed paragraphs without extra URLs`, () => {
      const passages = Array.from({ length: count }, (_, index) => ({ ...evidence[0], sourceRef: `capture-${index}`,
        url: `https://example.org/document-${index}` }));
      const text = '**Preserved answer.**';
      const rendered = parseGroundedWebAnswer(envelope(passages.map(({ sourceRef }) => ({ sourceRef })), text), passages);

      expect(rendered).to.equal(text + passages.map(passage => `\n\n[example.org](<${passage.url}>)`).join(''));
      expect([...extractCitedWebUrls(rendered)]).to.deep.equal(passages.map(passage => passage.url));
    });
  }

  it('preserves inline citations, code and markup while separately appending only missing selected URLs', () => {
    const thirdUrl = 'https://example.org/third';
    const passages = [...evidence, { ...evidence[0], sourceRef: 'capture-three', url: thirdUrl }];
    const text = `**Details** [first](${firstUrl}).\n\nCode: \`${secondUrl}\`.\n\n~~~text\n${thirdUrl}\n~~~\n\n<div>Preserve markup.</div>`;
    const rendered = parseGroundedWebAnswer(envelope([firstWitness, secondWitness, { sourceRef: 'capture-three' }], text), passages);

    expect(rendered).to.equal(`${text}\n\n[example.org](<${secondUrl}>)\n\n[example.org](<${thirdUrl}>)`);
    expect([...extractCitedWebUrls(rendered)]).to.deep.equal([firstUrl, secondUrl, thirdUrl]);
  });

  it('lets the audit witness an AO-shaped two-source answer and each server-added citation using its own source', () => {
    const text = 'Document 41 describes café storage.\n\nDocument 42 describes networking.';
    const view: WebFinalCandidateReview = { unobservedUrls: [], managedUrls: [firstUrl, secondUrl], searches: [], sources: [], evidence };
    const grounded = parseGroundedWebAnswer(envelope([firstWitness, secondWitness], text), evidence);
    const spans = webAuditSpans(grounded, view);
    const blocks = spans.draftSpans.map(draft => {
      const sourceRef = draft.text.includes('Document 41') || draft.text.includes(firstUrl) ? 'capture-one' : 'capture-two';

      return { draftSpanId: draft.id, evidenceSpanId: spans.evidenceSpans.find(passage => passage.sourceRef === sourceRef)!.id };
    });
    const result = parseWebEvidenceAnswer(JSON.stringify({ kind: 'final', blocks }), view, spans);

    expect(result.kind).to.equal('final');
    expect([...extractCitedWebUrls(result.text)]).to.deep.equal([firstUrl, secondUrl]);
    expect(spans.draftSpans).to.have.length(4);

    for (const draft of spans.draftSpans) expect(extractCitedWebUrls(draft.text).size).to.be.at.most(1);
  });

  it('still rejects a model-written mixed-source citation paragraph under a single audit witness', () => {
    const text = `[first](${firstUrl}) · [second](${secondUrl})`;
    const view: WebFinalCandidateReview = { unobservedUrls: [], managedUrls: [firstUrl, secondUrl], searches: [], sources: [], evidence };
    const spans = webAuditSpans(text, view);

    expect(() => parseWebEvidenceAnswer(JSON.stringify({ kind: 'final', blocks: [
        { draftSpanId: spans.draftSpans[0].id, evidenceSpanId: spans.evidenceSpans[0].id },
      ] }), view, spans)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
  });

  it('uses safe domain labels and angle-delimited URLs rather than untrusted titles', () => {
    const url = 'https://example.org/path(with-parentheses)?label=one%20two';
    const passages: WebCitationCorrection['evidence'] = [{ ...evidence[0], url, title: '](javascript:alert(1)) <script>malicious title</script>' }];
    const rendered = parseGroundedWebAnswer(envelope([firstWitness], 'A concise answer.'), passages);

    expect(rendered).to.equal(`A concise answer.\n\n[example.org](<${url}>)`);
    expect([...extractCitedWebUrls(rendered)]).to.deep.equal([url]);
    expect(rendered).not.to.include('malicious');
  });

  for (const url of ['javascript:alert(1)', 'https://user:password@example.org/private', 'http://127.0.0.1/private', 'https://example.org/private?api_key=secret']) {
    it(`does not render a rejected witness URL: ${url}`, () => {
      expect(() => parseGroundedWebAnswer(envelope([firstWitness], 'Answer.'), [{ ...evidence[0], url }])).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    });
  }

  it('renders every selected source missing from the answer even when another source is already cited', () => {
    const text = `Details [first](${firstUrl}).`;

    expect(parseGroundedWebAnswer(envelope([firstWitness, secondWitness], text), evidence)).to.equal(`${text}\n\n[example.org](<${secondUrl}>)`);
  });

  it('retains unknown links for the final mechanical citation recheck', () => {
    const text = 'See [unknown](https://example.net/unknown).';
    const rendered = parseGroundedWebAnswer(envelope([firstWitness], text), evidence);

    expect([...extractCitedWebUrls(rendered)]).to.deep.equal(['https://example.net/unknown', firstUrl]);
  });

  it('preserves server-owned authoritative passages without asking the model to copy Markdown', () => {
    const passages: WebCitationCorrection['evidence'] = [{ ...evidence[0], content: '**Document 41**: [café storage](https://example.org/detail).\nA second paragraph.' }];
    const text = `Details [first](${firstUrl}).`;
    const original = structuredClone(passages);

    expect(parseGroundedWebAnswer(envelope([firstWitness], text), passages)).to.equal(text);
    expect(passages).to.deep.equal(original);
  });

  it('does not authorize a full capture or another capture merely because its URL matches', () => {
    const text = `Details [first](${firstUrl}).`;

    expect(() => parseGroundedWebAnswer(envelope([{ sourceRef: 'unshown-capture-of-first-url' }], text), evidence)).to.throw(AIExecutionFailure);
  });

  it('accepts an authorized capture with multiple shown passages', () => {
    const passages: WebCitationCorrection['evidence'] = [evidence[0], { ...evidence[0], content: 'A later returned passage.' }];
    const text = `Details [first](${firstUrl}).`;

    expect(parseGroundedWebAnswer(envelope([firstWitness], text), passages)).to.equal(text);
  });

  it('resolves an exact recorded URL alias only to one distinct shown source', () => {
    const passages: WebCitationCorrection['evidence'] = [evidence[0], { ...evidence[0], content: 'Another actually shown passage.' }];
    const text = `Details [first](${firstUrl}).`;

    expect(parseGroundedWebAnswer(envelope([{ sourceRef: firstUrl }], text), passages)).to.equal(text);
  });

  it('prefers an exact shown sourceRef over a matching URL alias', () => {
    const passages: WebCitationCorrection['evidence'] = [
      { ...evidence[0], sourceRef: secondUrl }, evidence[1],
    ];
    const text = `Details [first](${firstUrl}).`;

    expect(parseGroundedWebAnswer(envelope([{ sourceRef: secondUrl }], text), passages)).to.equal(text);
  });

  it('rejects URL aliases shared by two distinct shown capture IDs', () => {
    const passages: WebCitationCorrection['evidence'] = [evidence[0], { ...evidence[0], sourceRef: 'another-capture' }];

    expect(() => parseGroundedWebAnswer(envelope([{ sourceRef: firstUrl }], 'Answer.'), passages))
      .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    expect(parseGroundedWebAnswer(envelope([firstWitness], 'Answer.'), passages)).to.include(firstUrl);
  });

  for (const alias of ['https://EXAMPLE.org/first', 'https://example.org/%66irst', `${firstUrl}/`, 'https://example.org/de/first', 'https://example.org/unseen']) {
    it(`rejects an unseen, guessed or normalized URL alias ${alias}`, () => {
      expect(() => parseGroundedWebAnswer(envelope([{ sourceRef: alias }], 'Answer.'), evidence, [alias]))
        .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    });
  }

  it('does not recover dropped snippets or unshown captures from the managed URL inventory', () => {
    const eligible = evidence.filter(passage => passage.observedKind === 'extracted_page');

    expect(() => parseGroundedWebAnswer(envelope([{ sourceRef: secondUrl }], 'Answer.'), eligible, [firstUrl, secondUrl]))
      .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    expect(parseGroundedWebAnswer(envelope([{ sourceRef: secondUrl }], 'Snippet answer.'), [evidence[1]]))
      .to.equal(`Snippet answer.\n\n[example.org](<${secondUrl}>)`);
  });

  it('does not resolve URL aliases from empty passages or invalid sourceRefs', () => {
    for (const patch of [{ content: ' ' }, { sourceRef: undefined }, { sourceRef: '' }, { sourceRef: ' ' }, { sourceRef: 'x'.repeat(201) }]) {
      expect(() => parseGroundedWebAnswer(envelope([{ sourceRef: firstUrl }], 'Answer.'), [{ ...evidence[0], ...patch }]))
        .to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    }
  });

  it('accepts a bounded exact recorded URL alias longer than a capture ID', () => {
    const url = `https://example.org/${'a'.repeat(300)}`;

    expect(parseGroundedWebAnswer(envelope([{ sourceRef: url }], 'Answer.'), [{ ...evidence[0], url }]))
      .to.equal(`Answer.\n\n[example.org](<${url}>)`);
  });

  it('allows ordinary links while requiring a witness for the managed citation', () => {
    const text = `See [first](${firstUrl}) and [the user link](https://example.net/user).`;

    expect(parseGroundedWebAnswer(envelope([firstWitness], text), evidence)).to.equal(text);
  });

  it('rejects witnesses with only empty passage content', () => {
    expect(() => parseGroundedWebAnswer(envelope([firstWitness], `See [first](${firstUrl}).`), [{ ...evidence[0], content: ' ' }])).to.throw(AIExecutionFailure);
  });

  for (const language of ['json', '']) {
    it(`accepts one exact outer Markdown ${language || 'unlabelled'} fence from a provider`, () => {
      expect(parseGroundedWebAnswer(` \n\`\`\`${language}\n${envelope([firstWitness, secondWitness])}\n\`\`\`\n `, evidence)).to.equal(answer);
    });
  }

  it('accepts an outer JSON fence with Windows line endings', () => {
    expect(parseGroundedWebAnswer(`\`\`\`json\r\n${envelope([firstWitness, secondWitness])}\r\n\`\`\``, evidence)).to.equal(answer);
  });

  for (const [name, text] of [
    ['commentary before a fence', `Here is the answer:\n\`\`\`json\n${envelope([firstWitness, secondWitness])}\n\`\`\``],
    ['commentary after a fence', `\`\`\`json\n${envelope([firstWitness, secondWitness])}\n\`\`\`\nDone`],
    ['nested fences', `\`\`\`json\n\`\`\`json\n${envelope([firstWitness, secondWitness])}\n\`\`\`\n\`\`\``],
    ['non-JSON fence', '```json\nThis is prose.\n```'],
    ['truncated JSON', envelope([firstWitness, secondWitness]).slice(0, -1)],
    ['extra commentary', `${envelope([firstWitness, secondWitness])}\nDone`],
    ['extra fields', JSON.stringify({ answer, citations: [firstWitness, secondWitness], confidence: 1 })],
    ['array envelope', JSON.stringify([{ answer, citations: [firstWitness, secondWitness] }])],
    ['missing citations', JSON.stringify({ answer })],
    ['unknown source', envelope([{ sourceRef: 'unknown' }])],
    ['missing sourceRef', envelope([{}])],
    ['blank sourceRef', envelope([{ sourceRef: ' ' }])],
    ['obsolete indexed witness', envelope([{ sourceRef: 'capture-one', passageIndex: 0 }])],
    ['obsolete quote witness', envelope([{ sourceRef: 'capture-one', quote: evidence[0].content }])],
    ['too many witnesses', envelope(Array.from({ length: 13 }, () => firstWitness))],
    ['oversized answer', envelope([firstWitness], 'x'.repeat(32_001))],
    ['oversized envelope', ' '.repeat(48_001)],
  ]) {
    it(`rejects ${name}`, () => {
      expect(() => parseGroundedWebAnswer(text, evidence)).to.throw(AIExecutionFailure).with.property('code', 'web_citation_unverified');
    });
  }
});
