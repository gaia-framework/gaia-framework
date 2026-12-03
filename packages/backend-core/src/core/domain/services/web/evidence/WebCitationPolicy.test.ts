import { expect } from 'chai';
import { extractCitedWebUrls, extractCitedWebUrlsInRange, extractReferencedWebUrls, findUnobservedWebQuotes, findUnobservedAttributedWebQuotes, renderWitnessedWebLinks, webAnswerWordCounts } from './WebCitationPolicy.js';

describe('Displayed web-answer word diagnostics', () => {
  it('counts link labels, code and joined inline words without counting destinations, titles or markup', () => {
    const markdown = 'he**ll**o [two words](https://example.org/a-long-destination "not visible") `three four`.';

    expect(webAnswerWordCounts(markdown)).to.deep.equal({ whitespaceWords: 5, unicodeWords: 5 });
    expect(webAnswerWordCounts('## Heading\n\n- One\n- Two\n\n```js\nconst x = 1;\n```').whitespaceWords).to.equal(6);
  });

  it('counts actually referenced footnotes once and omits unused definitions and image destinations', () => {
    const markdown = 'One [label][source].[^note] Again.[^note]\n\n[source]: https://example.org/hidden\n\n'
      + '[^note]: Two visible words.\n\n[^unused]: Do not count these words.\n\n![image alt](https://example.org/image)';

    expect(webAnswerWordCounts(markdown).whitespaceWords).to.equal(6);
  });

  it('reports the distinction for unspaced languages without pretending whitespace is universal word segmentation', () => {
    const counts = webAnswerWordCounts('这是一个测试。');

    expect(counts.whitespaceWords).to.equal(1);
    expect(counts.unicodeWords).to.be.greaterThan(1);
    expect(webAnswerWordCounts(' --- … 😀 ')).to.deep.equal({ whitespaceWords: 0, unicodeWords: 0 });
  });

  it('does not hide an overlong answer by excluding visible citation labels from its count', () => {
    const prose = 'word '.repeat(178);

    expect(webAnswerWordCounts(`${prose}[Source label](https://example.org/not-a-word)`).whitespaceWords).to.equal(180);
  });
});

describe('Witnessed source-handle citation formatting', () => {
  const handle = '0b301259-e750-42d8-ae01-231831c71ddb';
  const url = 'https://www.iana.org/help/example-domains';
  const other = 'https://example.org/other';
  const aliases = new Map([[handle, url], ['other-capture', other]]);
  const render = (text: string, witnessed = [url, other]) => renderWitnessedWebLinks(text, new Set(witnessed), aliases);

  it('renders the retained Z UUID destination and orphan citation using only the witnessed exact URL', () => {
    const text = `Users are advised against relying on HTTP service [${url}](${handle}). [${handle}]`;
    const expected = `Users are advised against relying on HTTP service [${url}](<${url}>). [www.iana.org](<${url}>)`;

    expect(render(text)).to.equal(expected);
    expect([...extractCitedWebUrls(text, aliases)]).to.deep.equal([url]);
    expect(render(expected)).to.equal(expected);
  });

  it('preserves labels, simple titles, angle destinations, Unicode offsets and ordinary URL bytes', () => {
    const text = `😀 [**Source**](<${handle}> "Original title") and [ordinary](https://example.net/a?x=1&y=2).`;

    expect(render(text)).to.equal(text.replace(`<${handle}>`, `<${url}>`));
  });

  it('resolves a cross-source handle inside the actual block range before source isolation', () => {
    const claim = 'Claim [citation](other-capture).';
    const text = `${claim}\n\n[Own source](${url})`;

    expect([...extractCitedWebUrlsInRange(text, 0, claim.length, aliases)]).to.deep.equal([other]);
    expect([...extractCitedWebUrlsInRange(text, claim.length + 2, text.length, aliases)]).to.deep.equal([url]);
    expect([...extractCitedWebUrls(text)]).to.deep.equal([url]);

    const orphan = 'Claim [other-capture].';

    expect([...extractCitedWebUrlsInRange(`${orphan}\n\n[Own source](${url})`, 0, orphan.length, aliases)]).to.deep.equal([other]);
  });

  it('requires a witnessed alias and leaves unknown handles and unrelated UUID prose unchanged', () => {
    const text = `[Source](${handle}) [${handle}] [unknown-capture] UUID ${handle}`;

    expect(render(text, [])).to.equal(text);
    expect(render(text, [other])).to.equal(text);
    expect(render(text)).to.equal(`[Source](<${url}>) [www.iana.org](<${url}>) [unknown-capture] UUID ${handle}`);
  });

  it('does not change code, images, HTML, link labels, escaped citations or defined references', () => {
    const text = `\`[${handle}] [Code](${handle})\`\n\n\`\`\`md\n[${handle}]\n\`\`\`\n\n`
      + `![${handle}](${handle}) [Label [${handle}]](https://example.net/ordinary) \\[${handle}]\n\n`
      + `<span>[${handle}]</span>\n\n[${handle}]: https://example.net/defined\n\n[${handle}]`;

    expect(render(text)).to.equal(text);
    expect([...extractCitedWebUrls(text, aliases)].sort()).to.deep.equal(['https://example.net/defined', 'https://example.net/ordinary']);
  });

  it('leaves nonliteral entity targets and ambiguous label/title boundaries unchanged', () => {
    const alias = new Map([['capture&item', url]]);
    const entity = '[Source](capture&amp;item)';

    expect(renderWitnessedWebLinks(entity, new Set([url]), alias)).to.equal(entity);

    const ambiguous = `[Source](<${handle}> "see ](${handle})")`;

    expect(render(ambiguous)).to.equal(ambiguous);
  });

  it('associates reachable footnote handles with their callsite, excluding unreachable definitions', () => {
    const claim = 'Claim[^note].';
    const text = `${claim}\n\n[^note]: [Source](${handle})\n\n[^unused]: [Hidden](other-capture)`;

    expect([...extractCitedWebUrlsInRange(text, 0, claim.length, aliases)]).to.deep.equal([url]);
    expect(render(text)).to.equal(text.replace(`](${handle})`, `](<${url}>)`));
  });
});

describe('Explicitly attributed source quotations', () => {
  const source = 'Die **`map()`** Methode von [`Array`](https://example.org/array) Instanzen erstellt ein neues Array, das mit den Ergebnissen einer bereitgestellten Funktion gefüllt ist, die auf jedes Element im aufrufenden Array angewendet wird.';
  const omission = 'Die map() Methode erstellt ein neues Array, das mit den Ergebnissen einer bereitgestellten Funktion gefüllt ist, die auf jedes Element im aufrufenden Array angewendet wird.';

  it('rejects the retained J172-character omission even without a URL in the quote paragraph', () => {
    expect(omission).to.have.lengthOf(172);
    expect(findUnobservedAttributedWebQuotes(`Laut der Dokumentation: "${omission}"\n\n[Source](https://example.org/array)`, [source]))
      .to.deep.equal([omission]);
  });

  it('accepts exact rendered source wording with Markdown formatting removed', () => {
    const exact = omission.replace('Methode erstellt', 'Methode von Array Instanzen erstellt');

    expect(findUnobservedAttributedWebQuotes(`“${exact}”`, [source])).to.deep.equal([]);
  });

  it('accepts one stylistic terminal period or comma inside an otherwise exact AX headline quotation', () => {
    const headline = 'AI Agents Are Logging Into Bank Accounts And Banks Can’t Tell';

    for (const [opener, closer] of [['“', '”'], ['"', '"'], ['„', '“'], ['„', '”']]) {
      for (const punctuation of ['.', ',']) {
        expect(findUnobservedAttributedWebQuotes(`${opener}${headline}${punctuation}${closer}`, [`# ${headline}`])).to.deep.equal([]);
      }
    }
  });

  it('does not let terminal styling rescue changed words, internal punctuation, question marks or exclamation marks', () => {
    const headline = 'AI Agents Are Logging Into Bank Accounts And Banks Can’t Tell';

    for (const altered of [headline.replace('Accounts And', 'Accounts, And') + '.', headline.replace('Agents', 'Robots') + '.',
    headline.toLowerCase() + '.', headline + '?', headline + '!', headline + '..', headline + '.,']) {
      expect(findUnobservedAttributedWebQuotes(`“${altered}”`, [headline])).to.deep.equal([altered]);
    }

    for (const actual of [headline + '?', headline + '!', headline + 'ing']) {
      expect(findUnobservedAttributedWebQuotes(`“${headline}.”`, [actual])).to.deep.equal([headline + '.']);
    }

    const prefix = 'This sufficiently detailed documentation describes model ';

    for (const [core, suffix, punctuation] of [['Alpha', 'Beta only.', '.'], ['Alpha', '\u20dd', '.'], ['123', '4', '.'],
    ['123', '.45', ','], ['123', ',45', '.']]) {
      expect(findUnobservedAttributedWebQuotes(`“${prefix}${core}${punctuation}”`, [`${prefix}${core}${suffix}`]))
        .to.deep.equal([`${prefix}${core}${punctuation}`]);
    }

    expect(findUnobservedAttributedWebQuotes(`“${headline}.”`, [`${headline}? Another heading: ${headline}`])).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(`“${headline}.”`, ['Another shown source passage.'])).to.deep.equal([headline + '.']);
  });

  it('checks both German quotation pairs against the exact shown wording', () => {
    const exact = omission.replace('Methode erstellt', 'Methode von Array Instanzen erstellt');

    for (const closer of ['“', '”']) {
      expect(findUnobservedAttributedWebQuotes(`Laut Dokumentation: „${exact}${closer}`, [source])).to.deep.equal([]);
      expect(findUnobservedAttributedWebQuotes(`Laut Dokumentation: „${omission}${closer}`, [source])).to.deep.equal([omission]);
      expect(findUnobservedWebQuotes(`„${omission}${closer} [Quelle](https://example.org/array)`, [source],
        new Set(['https://example.org/array']))).to.deep.equal([omission]);
    }
  });

  it('rejects a substantial unclosed German opener even when every quoted word is actually shown', () => {
    const exact = 'Ein neues Array, bei dem jedes Element das Ergebnis der Callback-Funktion ist.';

    expect(findUnobservedAttributedWebQuotes(`Die Dokumentation fasst es zusammen: „${exact}`, [exact])).to.deep.equal([exact]);
    expect(findUnobservedWebQuotes(`Die Dokumentation fasst es zusammen: „${exact}\n\n[Quelle](https://example.org/array)`,
      [exact], new Set(['https://example.org/array']))).to.deep.equal([]);
    expect(findUnobservedWebQuotes(`Die Dokumentation fasst es zusammen: „${exact} [Quelle](https://example.org/array)`,
      [exact], new Set(['https://example.org/array']))).to.have.length(1);
  });

  it('does not treat German delimiters in code or a short prose fragment as substantial source quotations', () => {
    const literal = `„${omission}`;

    for (const code of [`\`${literal}\``, `\`${literal}“\``, `\`\`\`text\n${literal}\n\`\`\``, `    ${literal}`]) {
      expect(findUnobservedAttributedWebQuotes(code, [])).to.deep.equal([]);
    }

    expect(findUnobservedAttributedWebQuotes('Ein kurzer Ausdruck: „kurz', [])).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes('An unmatched English opener “is not newly classified by this narrowly German rule.', [])).to.deep.equal([]);
  });

  it('does not flag a German quote closed after a soft line break in the same paragraph as malformed', () => {
    const text = `Die Dokumentation sagt: „${omission}\nWeitere Worte gehören zum selben Zitat.“`;

    expect(findUnobservedAttributedWebQuotes(text, [])).to.deep.equal([]);
  });

  it('keeps inline code words inside an enclosing German quotation without treating code delimiters as quotation boundaries', () => {
    const exact = 'Use `„value“` for this sufficiently long exact documentation quotation.';

    expect(findUnobservedAttributedWebQuotes(`„${exact}“`, [exact])).to.deep.equal([]);
  });

  it('retains the existing general helper’s ordinary-dialogue attribution boundary', () => {
    const text = `An ordinary conversation says "${omission}" without a source citation.`;

    expect(findUnobservedWebQuotes(text, [], new Set(['https://example.org/array']))).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(text, [source])).to.deep.equal([omission]);
  });

  it('does not borrow support absent from the explicitly supplied source evidence', () => {
    expect(findUnobservedAttributedWebQuotes(`"${omission}"`, ['Another actual source passage.'])).to.deep.equal([omission]);
  });

  it('checks prose in an attributed footnote-definition block whose reference may be supplied elsewhere', () => {
    expect(findUnobservedAttributedWebQuotes(`[^note]: "${omission}"`, [source])).to.deep.equal([omission]);
  });

  it('ignores quotation syntax inside inline, fenced and indented code', () => {
    const text = `\`"${omission}"\`\n\n\`\`\`text\n"${omission}"\n\`\`\`\n\n    "${omission}"`;

    expect(findUnobservedAttributedWebQuotes(text, [])).to.deep.equal([]);
  });

  it('keeps code words inside an enclosing prose quotation', () => {
    const text = 'Use `value` for this sufficiently long exact documentation quotation.';

    expect(findUnobservedAttributedWebQuotes(`"${text}"`, [text])).to.deep.equal([]);
  });

  it('retains the existing substantial-quotation threshold and normalization', () => {
    expect(findUnobservedAttributedWebQuotes('A short "hello world" dialogue.', [])).to.deep.equal([]);

    const exact = 'A café statement with enough words to be a substantial source quotation.';

    expect(findUnobservedAttributedWebQuotes(`"${exact.normalize('NFD')}"`, [exact])).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(`"${exact.toUpperCase()}"`, [exact])).to.deep.equal([exact.toUpperCase()]);
  });
});

describe('Citation association within rendered answer ranges', () => {
  const first = 'https://example.org/first';
  const other = 'https://example.net/other';
  const urls = (text: string, start = 0, end = text.length) => [...extractCitedWebUrlsInRange(text, start, end)];

  it('resolves a claim reference using the complete answer without lending authority to its definition block', () => {
    const claim = '[Claim from another block][ref].';
    const definition = `[ref]: ${first}`;
    const answer = `${claim}\n\n${definition}`;

    expect([...extractCitedWebUrls(claim)]).to.deep.equal([]);
    expect(urls(answer, 0, claim.length)).to.deep.equal([first]);
    expect(urls(answer, claim.length + 2)).to.deep.equal([]);
  });

  it('associates reachable footnote and nested-reference URLs with their calling block', () => {
    const claim = 'Claim[^note].';
    const answer = `${claim}\n\n[^note]: [Source][ref] and nested[^next].\n\n[^next]: [Other](${other})\n\n[ref]: ${first}`;

    expect(urls(answer, 0, claim.length)).to.deep.equal([first, other]);
    expect(urls(answer, claim.length + 2)).to.deep.equal([]);
  });

  it('uses the first actual duplicate definition, including case-folded reference identifiers', () => {
    const claim = '[Claim][SOURCE].';
    const answer = `${claim}\n\n[source]: ${first}\n[source]: ${other}`;

    expect(urls(answer, 0, claim.length)).to.deep.equal([first]);
    expect(urls(answer)).to.deep.equal([...extractCitedWebUrls(answer)]);
  });

  it('descends partially overlapping lists and blockquotes using UTF-16 source offsets', () => {
    const claim = '**[Inside][ref]**';
    const answer = `😀 Outside [other](${other}).\n\n> - ${claim}\n\n[ref]: ${first}`;
    const start = answer.indexOf(claim);

    expect(urls(answer, start, start + claim.length)).to.deep.equal([first]);
    expect(urls(answer, 0, start)).to.deep.equal([other]);
  });

  it('excludes unused definitions, unreachable footnotes, images and code', () => {
    const answer = `![Image](${first}) \`[Code](${first})\`\n\n\`\`\`md\n[Code](${first})\n\`\`\`\n\n[unused]: ${first}\n\n[^unused]: [Hidden](${other})`;

    expect(urls(answer)).to.deep.equal([]);

    const hidden = answer.indexOf('[Hidden]');

    expect(urls(answer, hidden, answer.length)).to.deep.equal([]);
  });

  it('excludes outside links and citations only partly contained in the half-open range', () => {
    const link = `[Selected](${first})`;
    const answer = `${link} [Outside](${other})`;

    expect(urls(answer, 0, link.length)).to.deep.equal([first]);
    expect(urls(answer, 0, link.length - 1)).to.deep.equal([]);
    expect(urls(answer, 1, link.length)).to.deep.equal([]);
    expect(urls(answer, link.length, link.length)).to.deep.equal([]);
    expect(urls('', 0, 0)).to.deep.equal([]);
  });

  it('rejects invalid source ranges rather than silently clipping them', () => {
    for (const [start, end] of [[-1, 1], [0, 4], [2, 1], [0.5, 1], [0, 1.5], [NaN, 1], [0, Infinity]]) {
      expect(() => extractCitedWebUrlsInRange('abc', start, end)).to.throw(RangeError);
    }
  });
});

describe('Witnessed bare-link rendering', () => {
  const mdn = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
  const render = (text: string, urls: readonly string[] = [mdn]) => renderWitnessedWebLinks(text, new Set(urls));

  it('formats the retained Gemini citation without changing its exact answer or URL', () => {
    const answer = 'Die Methode `map()` erstellt ein neues Array, das auf dem aufrufenden Array basiert. Die Funktionsweise ist so definiert, '
      + 'dass eine bereitgestellte Callback-Funktion auf jedes einzelne Element des ursprünglichen Arrays angewendet wird. '
      + 'Der Rückgabewert dieser Funktion für das jeweilige Element wird direkt als neues Element in das resultierende Array übernommen. '
      + 'Somit ist jedes Element im neuen Array exakt das Ergebnis der für das entsprechende Element ausgeführten Callback-Funktion. '
      + `Weitere Informationen sind unter ${mdn} zu finden.`;

    expect(render(answer)).to.equal(answer.replace(mdn, `<${mdn}>`));
  });

  it('uses UTF-16 source offsets after non-BMP prefixes and retains CRLF and trailing punctuation', () => {
    const text = `😀🧪 Quelle: ${mdn}.\r\n> 🔬 ${mdn}!\r\n`;

    expect(render(text)).to.equal(`😀🧪 Quelle: <${mdn}>.\r\n> 🔬 <${mdn}>!\r\n`);
  });

  it('keeps parentheses, query separators, valid percent encoding and literal URL casing', () => {
    const literal = 'HTTPS://EXAMPLE.COM/a_(b)?q=a%20b&next=%28x%29#section';
    const canonical = 'https://example.com/a_(b)?q=a%20b&next=%28x%29';
    const text = `(${literal}). https://example.org/nested_((x));`;

    expect(render(text, [canonical, 'https://example.org/nested_((x))']))
      .to.equal(`(<${literal}>). <https://example.org/nested_((x))>;`);
  });

  it('replaces multiple repeated URLs in reverse source order and is idempotent', () => {
    const text = `${mdn}\n\n**${mdn}** and https://example.org/other, then ${mdn}.`;
    const expected = `<${mdn}>\n\n**<${mdn}>** and <https://example.org/other>, then <${mdn}>.`;
    const urls = [mdn, 'https://example.org/other'];

    expect(render(text, urls)).to.equal(expected);
    expect(render(expected, urls)).to.equal(expected);
    expect([...extractCitedWebUrls(expected)]).to.deep.equal([...extractCitedWebUrls(text)]);
  });

  it('leaves inline, reference, angle-autolink and image syntax exactly intact', () => {
    const text = `[${mdn}](${mdn} "Title") [${mdn}][source] <${mdn}> ![${mdn}](${mdn})\n\n[source]: ${mdn}`;

    expect(render(text)).to.equal(text);
  });

  it('does not turn code, raw HTML, comments or unused definitions into rendered links', () => {
    const text = [`\`${mdn}\``, '```text', mdn, '```', '', `    ${mdn}`, '',
    `<div>\n${mdn}\n</div>`, '', `<span>${mdn}</span>`, '', `<!-- ${mdn} -->`, '',
    `[unused]: ${mdn}`, `[^unused]: ${mdn}`].join('\n');

    expect(render(text)).to.equal(text);
  });

  it('renders reachable footnote bodies once and leaves unreachable footnotes untouched', () => {
    const text = `Claim[^used] again[^used].\n\n[^used]: ${mdn}\n\n[^unused]: ${mdn}`;

    expect(render(text)).to.equal(`Claim[^used] again[^used].\n\n[^used]: <${mdn}>\n\n[^unused]: ${mdn}`);
  });

  it('does not format an unwitnessed destination or a matching visible label on another destination', () => {
    const text = `${mdn} https://unobserved.example.org/a [${mdn}](https://unobserved.example.org/b)`;

    expect(render(text)).to.equal(`<${mdn}> https://unobserved.example.org/a [${mdn}](https://unobserved.example.org/b)`);
    expect(render(text, [])).to.equal(text);
  });

  it('does not accept unsafe URLs even when the caller supplies them as witnessed', () => {
    const urls = ['http://127.0.0.1/path', 'https://localhost/', 'https://user:password@example.com/',
      'https://example.com/?access_token=secret', 'https://example.com:8443/', 'javascript:alert(1)'];
    const text = urls.join('\n');

    expect(render(text, urls)).to.equal(text);
  });

  it('conservatively leaves ambiguous escapes, malformed percent encoding, scheme-less and encoded text untouched', () => {
    const text = String.raw`https://example.com/a\_b https://example.com/a%ZZ www.example.com https://example.com/entities&amp;`;
    const urls = [...extractCitedWebUrls(text)];

    expect(render(text, urls)).to.equal(text);
  });

  it('does not repair absent protocols or normalize the literal URL in the answer', () => {
    expect(render('www.example.com and https://example.com', ['http://www.example.com/', 'https://example.com/']))
      .to.equal('www.example.com and <https://example.com>');
  });
});

describe('GFM bare web citations', () => {
  it('accepts explicit contextual URL examples inside inline and fenced code without calling them citations', () => {
    const text = 'Return `[requested](https://example.org/a_(b))` and `https://example.net/path` exactly.\n\n'
      + '```markdown\n[Source](https&colon;&sol;&sol;example.com/?a=1&amp;b=2)\n```';

    expect([...extractReferencedWebUrls(text)]).to.deep.equal([
      'https://example.org/a_(b)', 'https://example.net/path', 'https://example.com/?a=1&b=2',
    ]);
    expect([...extractCitedWebUrls(text)]).to.deep.equal([]);
  });

  it('recognizes nested list and blockquote citations while excluding actual indented code', () => {
    expect([...extractCitedWebUrls('- Claim\n    - [Source](https://example.com/nested)\n\n> [Quote](https://example.org/quote)\n\n    [Code](https://code.example.net/)')])
      .to.deep.equal(['https://example.com/nested', 'https://example.org/quote']);
  });

  it('checks quoted passages within nested list source paragraphs using the same GFM grammar', () => {
    const passage = 'This substantial fabricated quotation does not appear in the recorded source text.';
    const markdown = `- Claim\n    - “${passage}” [Source](https\\://example.com/)`;

    expect(findUnobservedWebQuotes(markdown, ['Different recorded source text.'], new Set(['https://example.com/']))).to.deep.equal([passage]);
  });

  it('counts only used footnotes and link destinations wrapping images', () => {
    const markdown = 'Claim[^used] [![Image][image]](https://example.net/linked-image)\n\n'
      + '[^used]: [Source](https://example.com/used)\n\n[^unused]: [Hidden](https://example.org/unused)\n\n[image]: https://image.example.com/';

    expect([...extractCitedWebUrls(markdown)]).to.deep.equal(['https://example.com/used', 'https://example.net/linked-image']);
  });

  it('uses CommonMark decoded destinations for inline and reference links', () => {
    const markdown = String.raw`[Escaped protocol](https\://unobserved.example.org/) [Escaped path](https://example.com/a\_b) `
      + '[Entity](https&colon;&sol;&sol;example.org/?a=1&amp;b=2) [Numeric][ref]\n\n'
      + '[ref]: https&#x3a;&#47;&#47;example.net/&#65;';

    expect([...extractCitedWebUrls(markdown)]).to.deep.equal([
      'https://unobserved.example.org/', 'https://example.com/a_b', 'https://example.org/?a=1&b=2', 'https://example.net/A',
    ]);
  });

  it('does not decode escaped entities or entity text inside GFM autolinks', () => {
    const markdown = String.raw`[Literal entity](https://example.com/?a=1\&amp;b=2) `
      + '<https://example.org/?a=1&amp;b=2> https://example.net/?a=1&amp;b=2';

    expect([...extractCitedWebUrls(markdown)]).to.deep.equal([
      'https://example.com/?a=1&amp;b=2', 'https://example.org/?a=1&amp;b=2', 'https://example.net/?a=1&amp;b=2',
    ]);
  });

  it('ignores parentheses and URLs within valid quoted link titles', () => {
    expect([...extractCitedWebUrls('[Source](https://example.com/ "A title ) https://unobserved.example.org/") '
      + "[Other](https://example.net/ 'An unmatched ( in a title')")]).to.deep.equal(['https://example.com/', 'https://example.net/']);
  });

  it('associates the retained Spanish source format and unknown bare URLs', () => {
    const mdn = 'https://developer.mozilla.org/es/docs/Web/JavaScript/Reference/Global_Objects/Array/map';

    expect([...extractCitedWebUrls(`Fuente MDN en español: ${mdn}`)]).to.deep.equal([mdn]);
    expect([...extractCitedWebUrls('A valid source https://example.com/ and unknown https://unobserved.example.org/article')])
      .to.deep.equal(['https://example.com/', 'https://unobserved.example.org/article']);
  });

  it('handles schemes, fragments, punctuation, emphasis and balanced parentheses', () => {
    const markdown = [
      'HTTPS://EXAMPLE.COM/one#section, http://example.org/two; https://example.net/three.',
      '**https://example.com/emphasized** (https://example.com/a_(b)).',
      'https://example.com/nested_((x)). https://example.com/a_(b)?q=(x)).',
      'https://example.com/entities&amp; https://example.com/punct!?;:._~',
    ].join('\n');

    expect([...extractCitedWebUrls(markdown)]).to.deep.equal([
      'https://example.com/one', 'http://example.org/two', 'https://example.net/three',
      'https://example.com/emphasized', 'https://example.com/a_(b)', 'https://example.com/nested_((x))',
      'https://example.com/a_(b)?q=(x)', 'https://example.com/entities', 'https://example.com/punct',
    ]);
  });

  it('excludes inline, fenced and indented code, comments, images and unused reference definitions', () => {
    const markdown = [
      '`https://inline.example.com/` ``https://double.example.com/``',
      '```text', 'https://fenced.example.com/', '```',
      '    https://indent.example.com/',
      '<!-- https://comment.example.com/ -->',
      '![https://alt.example.com](https://image.example.com/) ![Reference image][image]',
      '',
      '[image]: https://image-reference.example.com/',
      '[unused]: https://unused.example.com/',
      '',
      '[Used][source] https://visible.example.com/',
      '',
      '[source]: https://used.example.com/',
    ].join('\n');

    expect([...extractCitedWebUrls(markdown)]).to.deep.equal(['https://used.example.com/', 'https://visible.example.com/']);
  });

  it('uses explicit link destinations rather than bare URLs in labels or titles', () => {
    const markdown = '[https://label.example.com/](https://destination.example.com/ "https://title.example.com/") '
      + '[https://unsafe-label.example.com/](javascript:alert(1)) <img src="https://html.example.com/">';

    expect([...extractCitedWebUrls(markdown)]).to.deep.equal(['https://destination.example.com/']);
  });

  it('follows GFM autolink boundaries around reference suffixes, embedded backticks and HTML', () => {
    const markdown = [
      'https://example.com/before](after) https://example.org/before][reference]',
      'https://example.com/code`excluded`/after https://example.com/comment<!-- excluded -->/after',
      'https://exa`excluded`mple.org/ https://exa<!-- excluded -->mple.net/',
    ].join('\n');

    expect([...extractCitedWebUrls(markdown)]).to.deep.equal([
      'https://example.com/before', 'https://example.org/before', 'https://example.com/code%60excluded%60/after', 'https://example.com/comment',
      'https://exa`excluded`mple.org/',
    ]);
  });

  it('does not recognize a protocol embedded after an ASCII letter', () => {
    expect([...extractCitedWebUrls('abchttps://embedded.example.com/; prefixHTTPS://also.example.com/')]).to.deep.equal([]);
    expect([...extractCitedWebUrls('(https://example.com/)')]).to.deep.equal(['https://example.com/']);
  });

  it('rejects private addresses, credentials, signed queries, non-HTTP and oversized candidates as whole URLs', () => {
    const markdown = [
      'http://127.0.0.1/path', 'http://2130706433/', 'http://[::1]/', 'https://localhost/',
      'https://host.internal/', 'https://user:password@example.com/', 'https://example.com/?access_token=secret',
      'https://example.com/?%73ig=secret', 'https://example.com:8443/', 'javascript:alert(1)',
      `https://example.com/${'a'.repeat(2050)}`, 'https://user:password@example.com/http://nested.example.org/',
    ].join('\n');

    expect([...extractCitedWebUrls(markdown)]).to.deep.equal([]);
  });

  it('keeps adversarial embedded schemes and long punctuation tails bounded', function () {
    this.timeout(10000);

    const oversized = 'https://example.com/' + 'https://nested.example.org/'.repeat(20000) + ';'.repeat(20000);
    const repeated = 'https://example.com/ https://example.org/a_(b)). '.repeat(10000);

    expect([...extractCitedWebUrls(oversized)]).to.deep.equal([]);
    expect([...extractCitedWebUrls(repeated)]).to.deep.equal(['https://example.com/', 'https://example.org/a_(b)']);
  });
});
