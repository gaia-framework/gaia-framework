import assert from 'node:assert/strict';
import { orderWebReadLinks, selectWebReadLink, selectWebReadStart } from './WebReadFocusPolicy.js';
import { captureWindow } from './WebCapturePolicy.js';
import type { WebCapture } from '../../../models/web/WebCapture.js';

describe('Query-focused initial web reads', () => {
  const capture: WebCapture = { id: 'source', scope: { userId: 'u', conversationId: 'c', runId: 'r' }, toolInvocationId: 'opened',
    provider: 'tavily', kind: 'extracted_page', url: 'https://example.com/', observedAt: '2026-10-21T00:00:00Z', content: '', links: [] };
  const navigation = (count = 120) => Array.from({ length: count }, () => '[Navigation](https://example.org/navigation)');
  const window = (content: string, query?: string, count = 80) => captureWindow({ ...capture, content }, selectWebReadStart(content, query, count), count);

  it('selects the method label and definition beyond navigation using dotted identifiers as separate query terms', () => {
    const content = [...navigation(370), '[`Array.prototype.map()`](https://example.org/map)',
      ': Gibt ein neues Array mit den Ergebnissen einer Funktion für jedes Element zurück.', ...navigation()].join('\n');
    const result = window(content, 'MDN Array map neues Array');

    assert(result.startLine > 80);
    assert(result.content.includes('Array.prototype.map()'));
    assert(result.content.includes('Gibt ein neues Array'));
    assert(result.endLine - result.startLine <= 79);
    assert.equal(result.content, captureWindow({ ...capture, content }, result.startLine).content);
  });

  it('ignores query terms in destinations, link titles, raw HTML and unused definitions', () => {
    const content = [...navigation(), 'The needle definition explains how to create a new sequence.', ...navigation(),
      '[Report issue](https://example.org/needle/definition?needle=definition "needle definition")',
      '<div data-search="needle definition">needle definition</div>',
      '[unused]: https://example.org/needle/definition "needle definition"'].join('\n');
    const result = window(content, 'needle definition');

    assert(result.startLine < 125);
    assert(result.content.includes('The needle definition explains'));
    assert(!result.content.includes('Report issue'));
  });

  it('prefers a matching readable definition over a heading or navigation label alone', () => {
    const content = ['# Needle definition', 'Unrelated overview.', '[Needle definition](https://example.org/topic)', ...navigation(),
      'The needle definition describes the actual operation and its result.', ...navigation()].join('\n');
    const result = window(content, 'needle definition');

    assert(result.startLine > 80);
    assert(result.content.includes('actual operation and its result'));
  });

  it('uses subject headings to prefer explanatory prose over repeated exact identifiers in examples', () => {
    const definition = 'The transform operation creates a new collection from the result for each input item.';
    const content = ['# Collection.prototype.transform()', '', 'Widely available.', ...navigation(12), definition,
      ...navigation(100), '## Examples',
      'The collection argument is passed to `Collection.prototype.transform` with additional arguments.',
      ...Array.from({ length: 6 }, () => ['```js', 'Collection.prototype.transform.call(collection, callback);', '```']).flat(),
      ...navigation()].join('\n');
    const result = window(content, 'Collection.prototype.transform Reference English');

    assert(result.content.includes(definition));
    assert(!result.content.includes('additional arguments'));
    assert(result.endLine - result.startLine <= 79);
  });

  it('selects the retained Sphinx declaration-and-definition pairs before incidental dictionary mentions', () => {
    const lines = navigation(385);

    lines[11] = '# 5. Structures de données';
    lines[15] = '## 5.1. Compléments sur les listes';
    lines[17] = 'Le type liste dispose de méthodes supplémentaires. Voici toutes les méthodes des objets de type liste :';
    lines[19] = '`list.``append`(*x*)';
    lines[20] = ':   Ajoute un élément à la fin de la liste. Équivalent à `a[len(a):] =[x]`.';
    lines[21] = '';
    lines[22] = '`list.``extend`(*iterable*)';
    lines[23] = ":   Étend la liste en y ajoutant tous les éléments de l'itérable. Équivalent à `a[len(a):] = iterable`.";
    lines[230] = '## 5.5. Dictionnaires';
    lines[231] = '';
    lines[232] = "Un autre type de donnée très utile, natif dans Python, est le *dictionnaire*. Vous ne pouvez pas utiliser des listes comme clés, car les listes peuvent être modifiées en place en utilisant des affectations par position, par tranches ou via des méthodes comme `append()` ou `extend()`.";
    lines[233] = '';
    lines[234] = 'Une paire d’accolades crée un dictionnaire vide. Placer une liste de paires clé:valeur séparées par des virgules à l’intérieur des accolades ajoute les valeurs correspondantes au dictionnaire.';

    const result = window(lines.join('\n'), 'Python append extend liste documentation');

    assert(result.content.includes(lines[19]));
    assert(result.content.includes(lines[20]));
    assert(result.content.includes(lines[22]));
    assert(result.content.includes(lines[23]));
    assert(!result.content.includes(lines[232]));
  });

  it('keeps standalone code subjects and their prose together across blank lines without spending the budget on a long prefix', () => {
    const add = 'Adds one item to the collection using the documented single-item operation; the returned evidence includes this complete definition.';
    const merge = 'Adds every supplied item to the collection using the documented multi-item operation.';
    const content = [...navigation(), '🌍'.repeat(11950), '`Sequence.add`(*item*)', '', add, '',
      '`Sequence.merge`(*items*)', '', merge, ...navigation(),
      '## Other topics', 'Sequence `add()` and `merge()` names also occur in this unrelated collection example.', ...navigation()].join('\n');
    const result = window(content, 'Sequence add merge collection');

    assert(result.content.includes('`Sequence.add`(*item*)'));
    assert(result.content.includes(add));
    assert(result.content.includes('`Sequence.merge`(*items*)'));
    assert(result.content.includes(merge));
    assert(!result.content.includes('🌍'));
  });

  it('handles padded declarations and rejects a long malformed suffix without pairing its following prose', () => {
    const malformed = '`Sequence.add`' + ' '.repeat(8000) + 'unexpected suffix';
    const declaration = '\t `Sequence.add` \t (*item*)' + ' '.repeat(1000);
    const definition = 'Adds one item through the documented collection operation.';
    const content = [...navigation(), malformed, 'Unrelated prose.', ...navigation(8), declaration, definition, ...navigation()].join('\n');
    const result = window(content, 'Sequence add item', 3);

    assert(result.content.includes(declaration));
    assert(result.content.includes(definition));
    assert(!result.content.includes('unexpected suffix'));
  });

  for (const count of [1, 2, 3]) it(`keeps the best definition prose in a ${count}-line read without rewinding beyond its line budget`, () => {
    const declaration = '`Sequence.add`(*item*)';
    const definition = 'Adds each item to the collection using the documented operation.';
    const content = [...navigation(), declaration, '', definition, ...navigation()].join('\n');
    const result = window(content, 'Sequence add collection', count);

    assert(result.content.includes(definition));
    assert(result.endLine - result.startLine < count);

    if (count === 3) {
      assert.equal(result.startLine, 121);
      assert(result.content.includes(declaration));
    }
  });

  it('counts newline separators when deciding whether lookbehind fits the complete declaration and definition', () => {
    const declaration = '`Sequence.add`(*item*)';
    const definition = 'Adds each item to the collection using the documented operation.';
    const prefix = '🌍'.repeat(12000 - Array.from(declaration + definition).length);
    const content = [...navigation(), prefix, declaration, '', definition].join('\n');
    const result = window(content, 'Sequence add collection', 4);

    assert.equal(result.startLine, 122);
    assert(result.content.includes(declaration));
    assert(result.content.includes(definition));
    assert(!result.content.includes('🌍'));
  });

  it('selects code when only an example contains the requested term', () => {
    const content = ['# Collection operations', 'Operations produce a new collection.', ...navigation(),
      '```js', 'const result = specialTransform(collection);', '```', ...navigation()].join('\n');
    const result = window(content, 'specialTransform');

    assert(result.content.includes('const result = specialTransform(collection);'));
    assert(result.startLine > 80);
  });

  it('keeps the subject explanation ahead of later incidental prose using its plain method name', () => {
    const definition = 'The `transform()` operation creates a new collection from a function applied to each input item.';
    const content = ['# Collection.prototype.transform()', '', ...navigation(12), definition, ...navigation(100),
      '## Usage recommendations', 'Because transform creates a new collection, discarding returned collections is discouraged.', ...navigation()].join('\n');
    const result = window(content, 'Reference Collection.prototype.transform new collections English');

    assert(result.content.includes(definition));
    assert(!result.content.includes('discarding returned collections'));
  });

  it('segments multilingual words and normalizes Unicode without language-specific rules', () => {
    for (const [query, definition] of [
      ['配列 map 新しい', '配列の map は新しい配列を作成します。'],
      ['تحويل مصفوفة', 'تحويل مصفوفة ينتج مجموعة جديدة من القيم.'],
      ['Cafe\u0301 mapping', 'Café mapping creates a new sequence.'],
    ]) {
      const result = window([...navigation(), definition, ...navigation()].join('\n'), query);

      assert(result.startLine > 80);
      assert(result.content.includes(definition));
    }
  });

  it('anchors one-line and two-line reads at an actually matching line instead of its lookahead prefix', () => {
    const content = [...navigation(), '', '', 'The needle definition explains the operation.', ...navigation()].join('\n');

    for (const count of [1, 2]) {
      const result = window(content, 'needle definition', count);

      assert(result.content.includes('The needle definition'));
      assert(result.endLine - result.startLine < count);
    }

    const method = [...navigation(), '[`matrix.map()`](https://example.org/method)', ': Creates a new result from each element.', ...navigation()].join('\n');
    const result = window(method, 'map', 2);

    assert(result.content.includes('matrix.map()'));
    assert(result.content.includes('Creates a new result'));
  });

  it('never spends the character budget on lookbehind before the selected definition is shown', () => {
    const content = [...navigation(80), '🌍'.repeat(12000), 'Navigation', 'Navigation',
      'The needle definition explains the operation.', ...navigation()].join('\n');
    const result = window(content, 'needle definition');

    assert(result.startLine > 81);
    assert(result.content.includes('The needle definition'));

    const shortPage = ['🌍'.repeat(12000), 'The needle definition explains the operation.'].join('\n');

    assert(window(shortPage, 'needle definition').content.includes('The needle definition'));
  });

  for (const [kind, fenced] of [
    ['blockquote', ['> ```js', '> const needle = result();', '> ```']],
    ['list', ['- ```js', '  const needle = result();', '  ```']],
  ] as const) {
    it(`anchors one-line reads at ${kind} fenced code content rather than the opening marker`, () => {
      const content = [...navigation(), '', ...fenced, '', ...navigation()].join('\n');
      const result = window(content, 'needle result', 1);

      assert.equal(result.content, fenced[1]);
      assert.equal(result.startLine, 123);
      assert.equal(result.endLine, 123);
    });
  }

  it('retains the prefix for missing focus, missing overlap and already fully shown pages', () => {
    const content = [...navigation(), 'Other unrelated body'].join('\n');

    assert.equal(selectWebReadStart(content), 1);
    assert.equal(selectWebReadStart(content, '   '), 1);
    assert.equal(selectWebReadStart(content, 'absent'), 1);
    assert.equal(selectWebReadStart('Intro\nThe needle definition.', 'needle definition'), 1);
    assert.equal(selectWebReadStart(content, 'absent', Number.NaN), 1);
  });

  it('retains the document head when the selected passage already fits the initial physical window', () => {
    const header = '# Discovery report\nPublished: 21 October 2026';
    const definition = 'Researchers describe the needle discovery and its evidence.';
    const content = [header, ...navigation(24), definition, ...navigation(120)].join('\n');
    const result = window(content, 'needle discovery evidence');

    assert.equal(result.startLine, 1);
    assert(result.content.includes(header));
    assert(result.content.includes(definition));
    assert.equal(result.endLine, 80);
    // An explicitly small read must still show the match, not spend its allowance on the head.
    assert.equal(window(content, 'needle discovery evidence', 1).content, definition);
  });

  it('bounds query and document processing before selecting a physical capture window', () => {
    const content = `${'Navigation\n'.repeat(12000)}The absent definition`;

    assert.equal(selectWebReadStart(content, 'absent definition'), 1);
    assert.equal(selectWebReadStart([...navigation(), 'The needle definition', ...navigation()].join('\n'), `${'x'.repeat(400)} needle definition`), 1);
  });
});

describe('Query-focused recorded web link ordering', () => {
  it('promotes a later relevant visible label over common breadcrumb terms while preserving recorded objects', () => {
    const links = Array.from({ length: 25 }, (_, index) => ({ id: `link_${index + 1}`,
      text: index === 16 ? '`Collection.prototype.transform()`' : 'Collection navigation', url: `https://example.org/${index}` }));
    const original = structuredClone(links);
    const result = orderWebReadLinks(links, 'Collection transform');

    assert.strictEqual(result[0], links[16]);
    assert.equal(result[0].id, 'link_17');
    assert.deepEqual(result.slice(1), links.filter(link => link.id !== 'link_17'));
    assert.deepEqual(links, original);
    assert.deepEqual(new Set(result.map(link => link.id)), new Set(links.map(link => link.id)));
    assert(result.every(link => links.includes(link)));
  });

  it('weights rare label terms above common breadcrumb matches', () => {
    const links = [{ id: 'breadcrumb', text: 'Collection' }, { id: 'target', text: 'transform()' },
    { id: 'other', text: 'Collection overview' }, { id: 'another', text: 'Collection navigation' }];

    assert.equal(orderWebReadLinks(links, 'Collection transform')[0].id, 'target');
  });

  it('retains the input order for absent focus, absent overlap, and equal visible-label scores', () => {
    const links = [{ id: 'first', text: 'Topic', url: 'https://example.org/secret' }, { id: 'second', text: 'Topic' }, { id: 'blank' }];

    for (const focus of [undefined, '', '   ', 'absent', 'secret', 'Topic']) assert.deepEqual(orderWebReadLinks(links, focus), links);
  });

  it('segments Unicode and dotted technical identifiers using visible labels only', () => {
    for (const [query, text] of [['Cafe\u0301 mapping', 'Café mapping'], ['配列 変換', '配列の変換'],
    ['Matrix.prototype.transform', '`Matrix.prototype.transform()`']]) {
      const links = [{ id: 'unrelated', text: 'Navigation' }, { id: 'target', text }];

      assert.strictEqual(orderWebReadLinks(links, query)[0], links[1]);
    }
  });
});

describe('Query-focused recorded web link suggestion', () => {
  it('selects the recorded map handle on a related flatMap page from visible label overlap', () => {
    const sourceUrl = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/flatMap';
    const links = [{ id: 'link_1', text: 'Zum Hauptinhalt springen', url: `${sourceUrl}#content` },
    { id: 'link_6', text: 'Array', url: 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array' },
    { id: 'link_17', text: '`map()`', url: 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/map' },
    { id: 'link_18', text: 'Array reference', url: 'https://example.org/reference' },
    { id: 'link_19', text: 'Array navigation', url: 'https://example.org/navigation' }];
    const original = structuredClone(links);

    assert.strictEqual(selectWebReadLink(links, sourceUrl, 'Array map neues Array'), links[2]);
    assert.deepEqual(links, original);
  });

  it('skips the source document and its fragments even when their labels rank first', () => {
    const sourceUrl = 'https://example.org/collection';
    const links = [{ id: 'self', text: 'Collection transform', url: sourceUrl },
    { id: 'fragment', text: 'Collection transform', url: `${sourceUrl}#transform` },
    { id: 'target', text: 'transform()', url: 'https://example.org/transform' },
    { id: 'tie', text: 'transform()', url: 'https://example.org/other' }];

    assert.strictEqual(selectWebReadLink(links, `${sourceUrl}#overview`, 'Collection transform'), links[2]);
    assert.equal(selectWebReadLink(links.slice(0, 2), sourceUrl, 'transform'), undefined);
  });

  it('requires a focused visible label match rather than a URL match or arbitrary fallback', () => {
    const links = [{ id: 'unrelated', text: 'Navigation', url: 'https://example.org/transform' },
    { id: 'blank', url: 'https://example.org/collection' }];

    for (const focus of [undefined, '', '   ', 'transform', 'absent']) {
      assert.equal(selectWebReadLink(links, 'https://example.org/source', focus), undefined);
    }
  });
});
