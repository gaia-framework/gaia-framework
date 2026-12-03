import { expect } from 'chai';
import { findUnobservedWebQuotes, findUnobservedAttributedWebQuotes } from './WebCitationPolicy.js';

const sourceUrl = 'https://example.com/';
const sourceUrls = new Set([sourceUrl]);
const cited = (text: string) => `${text} [Source](${sourceUrl})`;

describe('web direct quotation evidence', () => {
  const source = 'Here\'s how new research could make sure your morning pick-me-up is "not your average Joe".';

  it('checks French and Spanish guillemets against verbatim source wording', () => {
    for (const [exact, changed] of [
      ['La méthode crée un nouveau tableau pour chaque élément de la collection.', 'La méthode crée un autre tableau pour chaque élément de la collection.'],
      ['El método crea una nueva matriz para cada elemento de la colección.', 'El método crea una matriz distinta para cada elemento de la colección.'],
    ]) {
      expect(findUnobservedWebQuotes(cited(`« ${exact} »`), [exact], sourceUrls)).to.deep.equal([]);
      expect(findUnobservedWebQuotes(cited(`« ${changed} »`), [exact], sourceUrls)).to.deep.equal([` ${changed} `]);
      expect(findUnobservedAttributedWebQuotes(`«${changed}»`, [exact])).to.deep.equal([changed]);
    }
  });

  it('checks substantial blockquotes carrying an explicit recorded source citation', () => {
    const exact = 'The map() method creates a new array by applying a callback to every item.';
    const changed = exact.replace('every', 'each');

    for (const citation of [`[Source](${sourceUrl})`, '[Source][ref]', `[Source](${sourceUrl}).`,
      `Source: [Source](${sourceUrl})`, `— [Source](${sourceUrl})`, `([Source](${sourceUrl}))`]) {
      const quote = (text: string) => `> ${text}\n>\n> ${citation}\n\n[ref]: ${sourceUrl}`;

      expect(findUnobservedWebQuotes(quote(exact), [exact], sourceUrls)).to.deep.equal([]);
      expect(findUnobservedWebQuotes(quote(changed), [exact], sourceUrls)).to.deep.equal([changed]);
      expect(findUnobservedAttributedWebQuotes(quote(changed), [exact])).to.deep.equal([changed]);
    }

    const first = 'The method creates a new array while preserving the original collection.';
    const second = 'Each returned element comes from the supplied callback function.';
    const paragraphs = `> ${first}\n>\n> ${second}\n>\n> [Source](${sourceUrl}).`;

    expect(findUnobservedAttributedWebQuotes(paragraphs, [`${first}\n\n${second}`])).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(paragraphs.replace('supplied', 'new'), [`${first}\n\n${second}`])).to.deep.equal([`${first}\n${second.replace('supplied', 'new')}`]);

    for (const [open, close] of [['“', '”'], ['"', '"'], ['„', '“'], ['«', '»']]) {
      const wrapped = `> ${open}${first}\n>\n> ${second}${close}\n>\n> [Source](${sourceUrl})`;

      expect(findUnobservedWebQuotes(wrapped, [`${first}\n\n${second}`], sourceUrls)).to.deep.equal([]);
      expect(findUnobservedAttributedWebQuotes(wrapped, [`${first}\n\n${second}`])).to.deep.equal([]);
      expect(findUnobservedAttributedWebQuotes(wrapped.replace('supplied', 'new'), [`${first}\n\n${second}`])).to.deep.equal([`${first}\n${second.replace('supplied', 'new')}`]);
    }

    const separate = `> “${first}”\n>\n> “${second}”\n>\n> [Source](${sourceUrl})`;

    expect(findUnobservedAttributedWebQuotes(separate, [`${first}\n\n${second}`])).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(separate.replace('supplied', 'new'), [`${first}\n\n${second}`])).to.deep.equal([`${first}\n${second.replace('supplied', 'new')}`]);
  });

  it('checks factual link labels throughout attributed blockquotes', () => {
    const exact = 'The map() method creates a new array by applying a callback to every item.';
    const changed = exact.replace('every item', 'each item without changing the original collection');

    for (const link of [(text: string) => `[${text}](${sourceUrl})`, (text: string) => `[${text}][ref]`]) {
      for (const text of [exact, changed]) {
        for (const quote of [link(text), text.replace(/every item|each item without changing the original collection/, link(text === exact ? 'every item' : 'each item without changing the original collection')),
          text.replace('map()', link('map()'))]) {
          const answer = `> ${quote}\n\n[ref]: ${sourceUrl}`;
          const expected = text === exact ? [] : [text];

          expect(findUnobservedWebQuotes(answer, [exact], sourceUrls)).to.deep.equal(expected);
          expect(findUnobservedAttributedWebQuotes(answer, [exact])).to.deep.equal(expected);
        }
      }
    }
  });

  it('omits explicit citation metadata without discarding ambiguous quoted words', () => {
    const exact = 'The documentation describes the behavior and identifies the original source.';
    const changed = exact.replace('original source', 'reliable Source');

    expect(findUnobservedWebQuotes(`> ${changed.replace('Source', `[Source](${sourceUrl})`)}`, [exact], sourceUrls)).to.deep.equal([changed]);

    for (const footer of [`Source: [A descriptive page title with many ordinary words](${sourceUrl})`,
      `Quelle: [Ein ausführlicher Titel der Dokumentationsseite](${sourceUrl})`, `[1](${sourceUrl})`, `[example.com](${sourceUrl})`,
      `[Documentation](${sourceUrl})`, `— [Documentation](${sourceUrl})`]) {
      expect(findUnobservedWebQuotes(`> ${exact}\n>\n> ${footer}`, [exact], sourceUrls)).to.deep.equal([]);
    }

    for (const prefix of ['', '— ', '(']) {
      const footer = `${prefix}[A specific article title naming its documentation topic](${sourceUrl})${prefix === '(' ? ')' : ''}`;

      expect(findUnobservedWebQuotes(`> “${exact}”\n>\n> ${footer}`, [exact], sourceUrls)).to.deep.equal([]);
    }

    const invented = 'Every original collection is changed';

    expect(findUnobservedWebQuotes(`> ${exact}\n>\n> ${invented}: [Source](${sourceUrl})`, [exact], sourceUrls)).not.to.deep.equal([]);
    expect(findUnobservedWebQuotes(`> [${changed}](${sourceUrl})\n>\n> Source: [Documentation](${sourceUrl})`, [exact], sourceUrls)).to.deep.equal([changed]);
  });

  it('resolves quotation references from the selected answer without borrowing another block evidence', () => {
    const exact = 'The map() method creates a new array by applying a callback to every item.';
    const other = 'Every original collection is modified immediately and all original values disappear.';
    const first = `> [${exact}][ref]`;
    const second = `> [${other}][ref]`;
    const answer = `${first}\n\n${second}\n\n[ref]: ${sourceUrl}`;
    const firstRange = { start: 0, end: first.length };
    const secondRange = { start: first.length + 2, end: first.length + 2 + second.length };

    expect(findUnobservedAttributedWebQuotes(answer, [exact], firstRange)).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(answer, [exact], secondRange)).to.deep.equal([other]);
    expect(findUnobservedAttributedWebQuotes(answer, [other], secondRange)).to.deep.equal([]);
    expect(() => findUnobservedAttributedWebQuotes(answer, [exact], { start: -1, end: first.length })).to.throw(RangeError);
    expect(() => findUnobservedAttributedWebQuotes(answer, [exact], { start: 0, end: answer.length + 1 })).to.throw(RangeError);
  });

  it('preserves ordinary blockquote formatting, code examples and exact technical inline words', () => {
    const exact = 'The map() method creates a new array by applying a callback to every item.';
    const changed = exact.replace('every', 'each');

    expect(findUnobservedAttributedWebQuotes(`> ${changed}\n\n[Source](${sourceUrl})`, [exact])).to.deep.equal([]);
    expect(findUnobservedWebQuotes(`> ${changed} [Other](https://other.example.org/)`, [exact], sourceUrls)).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(`> \`\`\`text\n> «${changed}»\n> \`\`\`\n>\n> [Source](${sourceUrl})`, [exact])).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(`\`«${changed}»\`\n\n\`\`\`text\n«${changed}»\n\`\`\``, [exact])).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(`> ${exact.replace('map()', '`map()`')} [Source](${sourceUrl})`, [exact])).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(`> “${exact}” [Source](${sourceUrl})`, [exact])).to.deep.equal([]);

    const technical = 'Use `«value»` for this sufficiently long exact documentation quotation.';

    expect(findUnobservedAttributedWebQuotes(`«${technical}»`, [technical])).to.deep.equal([]);
    expect(findUnobservedAttributedWebQuotes(changed, [exact])).to.deep.equal([]);
  });

  it('detects the actual live pick-up versus pick-me-up quotation error beside its recorded source citation', () => {
    const quote = 'Here’s how new research could make sure your morning pick-up is ‘not your average Joe’.';
    const paragraph = `The page says “${quote}”  \nSource: [13ABC](${sourceUrl})`;

    expect(findUnobservedWebQuotes(paragraph, [source], sourceUrls)).to.deep.equal([quote]);
  });

  it('accepts equivalent apostrophes, whitespace and an exact quoted passage', () => {
    const quote = 'Here’s how new research could make sure your morning pick-me-up';

    expect(findUnobservedWebQuotes(cited(`“${quote}”`), [source.replace('new research', 'new\nresearch')], sourceUrls)).to.deep.equal([]);
  });

  it('accepts conventional inner single quotation marks inside an outer direct quotation', () => {
    const correct = 'Here’s how new research could make sure your morning pick-me-up is ‘not your average Joe’.';

    expect(findUnobservedWebQuotes(cited(`The page says “${correct}”`), [source], sourceUrls)).to.deep.equal([]);

    const changed = correct.replace('pick-me-up', 'pick-up');

    expect(findUnobservedWebQuotes(cited(`The page says “${changed}”`), [source], sourceUrls)).to.deep.equal([changed]);
  });

  it('accepts the live neutrino quote with rendered Markdown links and a trailing omission', () => {
    const sourceText = 'Half of the 137 giant neutrino sensors being built by the UK for the [Deep Underground Neutrino Experiment (DUNE)](https://www.dunescience.org/) in the US are now complete, marking an important step.';
    const quoted = 'Half of the 137 giant neutrino sensors being built by the UK for the Deep Underground Neutrino Experiment (DUNE) in the US are now complete…';

    expect(findUnobservedWebQuotes(cited(`“${quoted}”`), [sourceText], sourceUrls)).to.deep.equal([]);
  });

  it('does not inspect code examples, short terms, or unquoted paraphrases', () => {
    expect(findUnobservedWebQuotes(cited(`\`"${source}"\`\n\n"short term"\nA summary without quotation marks.`), [], sourceUrls)).to.deep.equal([]);
    expect(findUnobservedWebQuotes(`\`\`\`text\n"${source}"\n\`\`\`\n\n${cited('Reference')}`, [], sourceUrls)).to.deep.equal([]);
  });

  it('accepts a quotation supplied by the user without declaring it independent web evidence', () => {
    const userText = 'The user supplied this lengthy question about experimental coffee research.';

    expect(findUnobservedWebQuotes(cited(`You asked “${userText}”`), [source, userText], sourceUrls)).to.deep.equal([]);
  });

  it('does not accept a changed word merely because the citation URL exists', () => {
    const quote = 'A scientific discovery conclusively confirms the entire hypothesis today.';

    expect(findUnobservedWebQuotes(cited(`“${quote}”`), ['A scientific discovery tentatively supports the hypothesis.'], sourceUrls)).to.deep.equal([quote]);
  });

  it('checks the complete quotation beyond one thousand characters', () => {
    const observed = 'The recorded passage preserves its original exact wording. '.repeat(24);
    const changed = observed.replace('original', 'invented');

    for (const [open, close] of [['“', '”'], ['"', '"'], ['„', '“']]) {
      expect(findUnobservedWebQuotes(cited(`${open}${observed}${close}`), [observed], sourceUrls)).to.deep.equal([]);
      expect(findUnobservedWebQuotes(cited(`${open}${changed}${close}`), [observed], sourceUrls)).to.deep.equal([changed]);
    }
  });

  it('does not let a repeated opening delimiter hide an invented outer quotation', () => {
    const known = 'This is the exact observed inner quotation with sufficient source wording.';
    const invented = 'This outer assertion invents a major historical event without any source support. ';

    for (const [open, close] of [['“', '”'], ['"', '"'], ['„', '“'], ['„', '”']]) {
      const invalid = `${open}${invented}${open}${known}${close}${close}`;
      const unobserved = findUnobservedWebQuotes(cited(invalid), [known], sourceUrls);

      expect(unobserved.some(quote => quote.includes(invented))).to.be.true;
    }
  });

  it('preserves inline technical words and ignores emphasis wrappers inside quotations', () => {
    const text = 'The map() method creates a new array by applying a callback to every item.';

    expect(findUnobservedWebQuotes(cited(`“${text.replace('map()', '`map()`')}”`), [text], sourceUrls)).to.deep.equal([]);
    expect(findUnobservedWebQuotes(cited(`“${text}”`), [text.replace('map()', '*map()*')], sourceUrls)).to.deep.equal([]);
    expect(findUnobservedWebQuotes(cited(`“${text}”`), [text.replace('map()', '_map()_')], sourceUrls)).to.deep.equal([]);
  });

  it('does not treat a Markdown link tooltip as a direct source quotation', () => {
    expect(findUnobservedWebQuotes('[Reference](https://example.com/ "A descriptive tooltip with more than forty characters in its title")', [], sourceUrls)).to.deep.equal([]);
  });

  it('preserves quoted inline-code words inside outer quotations without treating code as its own quotation', () => {
    const text = 'Use "hello" to display the greeting, then return the current result without mutation.';
    const technical = text.replace('"hello"', '`"hello"`');

    for (const [open, close] of [['“', '”'], ['"', '"']]) {
      expect(findUnobservedWebQuotes(cited(`${open}${technical}${close}`), [text], sourceUrls)).to.deep.equal([]);
      expect(findUnobservedWebQuotes(cited(`${open}${technical.replace('hello', 'goodbye')}${close}`), [text], sourceUrls)).to.have.length(1);
    }

    expect(findUnobservedWebQuotes(cited('`"' + text + '"`'), [], sourceUrls)).to.deep.equal([]);
  });

  it('leaves fictional dialogue and quotations from prior chat in separate paragraphs outside source enforcement', () => {
    const fictional = 'I will use a new array so the original list stays untouched in my example.';
    const prior = 'We previously agreed to keep the original sample list and transform a copy.';
    const answer = cited('MDN explains array mapping.') + `\n\nFictional dialogue example:\nAlice says “${fictional}”\n\nAs I said earlier, “${prior}”`;

    expect(findUnobservedWebQuotes(answer, [source], sourceUrls)).to.deep.equal([]);
  });

  it('requires a recorded citation in the quote paragraph, not a code URL or another paragraph', () => {
    const quote = 'A scientific discovery conclusively confirms the entire hypothesis today.';

    for (const text of [`“${quote}”`, `“${quote}” \`${sourceUrl}\``, `“${quote}” [Unobserved](https://other.example.org/)`,
    `“${quote}”\n\n${cited('Separate paragraph.')}`]) {
      expect(findUnobservedWebQuotes(text, [source], sourceUrls)).to.deep.equal([]);
    }
  });

  it('checks reference and bare citations with full-document definitions and normalized fragments', () => {
    const quote = 'A scientific discovery conclusively confirms the entire hypothesis today.';

    expect(findUnobservedWebQuotes(`“${quote}” [Source][ref]\n\n[ref]: ${sourceUrl}#section`, [source], sourceUrls)).to.deep.equal([quote]);
    expect(findUnobservedWebQuotes(`“${quote}” ${sourceUrl}#section`, [source], sourceUrls)).to.deep.equal([quote]);
  });
});
