import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { it as test } from 'mocha';
import { validateScenarioEvidence, type QualityEvidence, type QualityReview } from '../../acceptance/web/support/quality/WebQualityEvidence.ts';

const url = 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
const day = { startDate: '2026-10-20', endDate: '2026-10-21' };
const pageText = 'Published October 20, 2026.\nScientists measured a new signal.';
const capture = (id = 'page', pageUrl = url) => ({ id, kind: 'extracted_page', url: pageUrl,
  scope: { runId: 'run', conversationId: 'conversation', userId: 'user' }, toolInvocationId: `open-${id}`,
  observedAt: '2026-10-20T12:00:00Z', content: pageText });
const source = (page = capture(), citedInAnswer = true) => ({ sourceRef: page.id, url: page.url,
  toolInvocationId: page.toolInvocationId, observedKind: page.kind, observedAt: page.observedAt, citedInAnswer });
const window = (page = capture()) => ({ sourceRef: page.id, url: page.url, observedKind: page.kind, content: page.content });
const evidence = (pages = [capture()]): QualityEvidence => ({
  scope: { runId: 'run', conversationId: 'conversation', userId: 'user' },
  invocations: pages.map(page => ({ id: page.toolInvocationId, functionName: 'web_open', status: 'completed' })),
  attempts: pages.map(page => ({ toolInvocationId: page.toolInvocationId, provider: 'tavily', status: 'accepted' })),
  operations: pages.map(page => ({ toolInvocationId: page.toolInvocationId, operation: 'web_open', status: 'accepted', result: JSON.stringify(window(page)) })),
  captures: pages,
});
const answer = (text = `[Source](${url})`, sources = [source()]) => ({ runId: 'run', message: {
  conversationId: 'conversation', content: [{ type: 'text', text }], webSources: { version: 1, entries: sources },
} });
const check = (result = answer(), observed = evidence(), id = 'citations', tools: string[] = ['web_open'], review?: QualityReview) => {
  const errors: string[] = [];

  validateScenarioEvidence({ id, requiredTools: tools }, result, observed, errors, day, review);

  return errors;
};
const newsEvidence = (): QualityEvidence => {
  const observed = evidence();

  observed.invocations.push({ id: 'search', functionName: 'web_search', status: 'completed', displayArguments: JSON.stringify({
      value: { topic: 'news', ...day, filterByPublishedDate: true },
    }) });
  observed.operations.push({ toolInvocationId: 'search', operation: 'web_search', status: 'accepted', result: JSON.stringify({ results: [] }) });

  return observed;
};
const review = (): QualityReview => ({ publication: { sourceRef: 'page', dateText: 'October 20, 2026', quote: 'Published October 20, 2026.' },
  claims: [{ sourceRef: 'page', quote: 'Scientists measured a new signal.', answerExcerpt: 'A new signal was measured.' }] });
const newsAnswer = () => answer(`A new signal was measured. [Source](${url})`);

const lengthCheck = (text: string, maximum: unknown = 179) => {
  const errors: string[] = [];

  validateScenarioEvidence({ id: 'word-limit', requiredTools: ['web_open'], maxWhitespaceWords: maximum as number },
    answer(text), evidence(), errors);

  return errors;
};

test('an explicit under-180 gate accepts 179 displayed whitespace words and rejects 180', () => {
  const prose = (count: number) => Array.from({ length: count }, () => 'word').join(' ');

  assert.deepEqual(lengthCheck(`${prose(178)} [Source](${url})`), []);
  assert(lengthCheck(`${prose(179)} [Source](${url})`).includes('Answer exceeds scenario maximum of 179 whitespace words: 180'));

  const errors: string[] = [];

  validateScenarioEvidence({ id: 'no-word-limit', requiredTools: ['web_open'] },
    answer(`${prose(180)} [Source](${url})`), evidence(), errors);

  assert.deepEqual(errors, []);
});

test('word qualification counts visible citation labels but excludes destinations and titles', () => {
  const prose = Array.from({ length: 177 }, () => 'word').join(' ');
  const title = Array.from({ length: 200 }, () => 'hidden').join(' ');

  assert.deepEqual(lengthCheck(`${prose} [Source label](${url} "${title}")`), []);
  assert(lengthCheck(`extra ${prose} [Source label](${url} "${title}")`)
    .includes('Answer exceeds scenario maximum of 179 whitespace words: 180'));
});

test('malformed word-limit metadata fails closed without coercion or silently disabling the gate', () => {
  for (const maximum of [null, '179', 0, -1, 179.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert(lengthCheck(`[Source](${url})`, maximum).includes('Invalid scenario maximum whitespace word count'), String(maximum));
  }
});

test('malformed saved answer text cannot qualify through string coercion beside a valid citation', () => {
  assert.deepEqual(check(), []);

  for (const text of [{}, ['malformed prose'], 42, null, undefined]) {
    const result = answer();

    result.message.content.push({ type: 'text', text: text as unknown as string });

    assert(check(result).includes('Saved answer contains invalid text content'));
  }
});

test('word qualification preserves exact-page scope and citation qualification', () => {
  const text = `${Array.from({ length: 179 }, () => 'word').join(' ')} [Source](${url})`;
  const errors: string[] = [];

  validateScenarioEvidence({ id: 'restricted-length', requiredTools: ['web_open'], maxWhitespaceWords: 179,
    allowedOpenedUrl: 'https://example.org/another-page' }, answer(text), evidence(), errors);

  assert(errors.some(error => error.includes('Answer exceeds scenario maximum')));
  assert(errors.some(error => error.includes('Opened capture outside allowed URL')));
  assert(lengthCheck('[Invented](https://example.org/unobserved)').some(error => error.includes('Answer links an unobserved URL')));
});

test('unfinished Runs remain unqualified without comparing private captures to an absent answer scope', () => {
  for (const result of [undefined, { runId: 'run', status: 'cancelled' }, { ...answer(), status: 'failed' }]) {
    const errors: string[] = [];

    validateScenarioEvidence({ id: 'fresh-news', requiredTools: ['web_open'] }, result, evidence(), errors, day);

    assert.deepEqual(errors, ['No completed saved answer; answer quality and citations remain unqualified']);
  }

  const completed = { ...answer(), status: 'completed' };

  assert.deepEqual(check(completed), []);

  const foreign = evidence();

  foreign.captures = [{ ...capture(), scope: { runId: 'another-run', conversationId: 'conversation', userId: 'user' } }];

  assert(check(answer(), foreign).some(error => error.includes('Capture lacks accepted invocation or answer scope')));
});

test('reviewed ordinal publication dates retain exact source quotes and the requested calendar day', () => {
  const observed = newsEvidence();
  const page = capture();

  page.content = 'Published Tue, 20th Oct 2026 (Today).\nScientists measured a new signal.';
  observed.captures = [page];
  observed.operations[0].result = JSON.stringify(window(page));

  const checked = review();

  checked.publication = { sourceRef: 'page', dateText: '20th Oct 2026', quote: 'Published Tue, 20th Oct 2026 (Today).' };

  assert.deepEqual(check(newsAnswer(), observed, 'fresh-news', ['web_search', 'web_open'], checked), []);
  checked.publication.dateText = '21st Oct 2026';

  assert(check(newsAnswer(), observed, 'fresh-news', ['web_search', 'web_open'], checked)
    .includes('Reviewed publication date does not match the requested day'));
});

test('additional locale scenarios require accepted strict-language search and a cited opened host', () => {
  const french = capture('french', url.replace('/en-US/', '/fr/'));
  const observed = evidence([french]);
  const invocation = { id: 'search', functionName: 'web_search', status: 'completed',
    displayArguments: JSON.stringify({ value: { language: 'fr', filterByLanguage: true } }) };

  observed.invocations.push(invocation);
  observed.operations.push({ toolInvocationId: 'search', operation: 'web_search', status: 'accepted' });

  const result = answer(`[MDN](${french.url})`, [source(french)]);
  const scenario = { id: 'locale-french', requiredTools: ['web_search', 'web_open'],
    requiredLanguage: 'fr', requiredOpenedHost: 'developer.mozilla.org' };
  const inspect = () => {
    const errors: string[] = [];

    validateScenarioEvidence(scenario, result, observed, errors);

    return errors;
  };

  assert.deepEqual(inspect(), []);
  invocation.displayArguments = JSON.stringify({ value: { language: 'de', filterByLanguage: true } });

  assert(inspect().some(error => error.includes('strict fr language')));
  invocation.displayArguments = JSON.stringify({ value: { language: 'fr', filterByLanguage: false } });

  assert(inspect().some(error => error.includes('strict fr language')));
  invocation.displayArguments = JSON.stringify({ value: { language: 'fr', filterByLanguage: true } });
  scenario.requiredOpenedHost = 'docs.python.org';

  assert(inspect().some(error => error.includes('No opened and cited page from docs.python.org')));
});

const restrictedEvidence = (pages = [capture()]): QualityEvidence => {
  const observed = evidence(pages);

  observed.invocations.forEach((invocation, index) => {
    invocation.displayArguments = JSON.stringify({ value: { url: pages[index].url } });
  });

  return observed;
};
const restrictedCheck = (observed = restrictedEvidence(), allowedOpenedUrl = url) => {
  const errors: string[] = [];

  validateScenarioEvidence({ id: 'publication-role-restricted', requiredTools: ['web_open'], allowedOpenedUrl },
    answer(), observed, errors);

  return errors;
};

test('exact-page scope allows direct and cached opens only when the recorded source resolves to that page', () => {
  const observed = restrictedEvidence();

  observed.invocations.push({ id: 'cached', functionName: 'web_open', status: 'completed',
    displayArguments: JSON.stringify({ value: { sourceRef: 'page', startLine: 20, lineCount: 80 } }),
    displayResult: JSON.stringify({ value: window() }) });

  assert.deepEqual(restrictedCheck(observed), []);
  observed.invocations[0].displayArguments = JSON.stringify({ value: { url: `${url}#description` } });

  assert.deepEqual(restrictedCheck(observed), []);
});

test('exact-page scope rejects every extra opened capture even when uncited or on the same host', () => {
  for (const extraUrl of [url.replace('/map', '/filter'), `${url}?other=1`, 'https://example.org/other']) {
    const observed = restrictedEvidence([capture(), capture('extra', extraUrl)]);

    assert.deepEqual(check(answer(), observed), []);
    assert(restrictedCheck(observed).some(error => error.includes('Opened capture outside allowed URL')), extraUrl);
    observed.invocations[0].displayArguments = JSON.stringify({ value: { sourceRef: 'extra' } });

    assert(restrictedCheck(observed).some(error => error.includes('web_open target outside allowed URL')), extraUrl);
    observed.invocations[1].displayArguments = JSON.stringify({ value: { url } });

    assert(restrictedCheck(observed).some(error => error.includes('Opened capture outside allowed URL')), extraUrl);
  }
});

test('exact-page scope rejects outside open attempts even without a returned capture', () => {
  for (const extraUrl of [url.replace('/map', '/filter'), 'https://example.org/other']) {
    const observed = restrictedEvidence();

    observed.invocations.push({ id: 'failed-open', functionName: 'web_open', status: 'failed',
      displayArguments: JSON.stringify({ value: { url: extraUrl } }) });

    assert(restrictedCheck(observed).some(error => error.includes('web_open target outside allowed URL')), extraUrl);
  }
});

test('exact-page cached scope cannot borrow an unproven source handle or trust displayed result URLs', () => {
  for (const sourceRef of ['unknown', 'foreign', 'unaccepted']) {
    const observed = restrictedEvidence(sourceRef === 'unknown' ? [capture()] : [capture(), capture(sourceRef)]);

    if (sourceRef === 'foreign') {
      observed.captures[1] = { ...capture(sourceRef), scope: { runId: 'foreign', conversationId: 'conversation', userId: 'user' } };
    }

    if (sourceRef === 'unaccepted') observed.operations[1].status = 'failed';

    observed.invocations.push({ id: 'cached', functionName: 'web_open', status: 'completed',
      displayArguments: JSON.stringify({ value: { sourceRef } }), displayResult: JSON.stringify({ value: window() }) });

    assert(restrictedCheck(observed).some(error => error.includes('Cannot verify web_open target')), sourceRef);
  }

  const observed = restrictedEvidence([capture(), capture('page', 'https://example.org/ambiguous')]);

  observed.invocations.push({ id: 'cached', functionName: 'web_open', status: 'completed',
    displayArguments: JSON.stringify({ value: { sourceRef: 'page' } }) });

  assert(restrictedCheck(observed).some(error => error.includes('Cannot verify web_open target')));
});

test('exact-page scope resolves search-result source handles using accepted scoped captures', () => {
  const observed = restrictedEvidence();
  const discovery = { ...capture('discovery'), kind: 'search_result', toolInvocationId: 'search' };

  observed.captures.push(discovery);
  observed.invocations.push({ id: 'search', functionName: 'web_search', status: 'completed' });
  observed.operations.push({ toolInvocationId: 'search', operation: 'web_search', status: 'accepted',
    result: JSON.stringify({ results: [{ sourceRef: discovery.id, url, observedKind: discovery.kind, content: pageText }] }) });
  observed.invocations[0].displayArguments = JSON.stringify({ value: { sourceRef: discovery.id } });

  assert.deepEqual(restrictedCheck(observed), []);
});

test('exact-page scope fails closed for missing, malformed or ambiguous open targets and invalid scenario URLs', () => {
  for (const args of [{}, { url: 1 }, { sourceRef: 1 }, { url, sourceRef: 'page' }]) {
    const observed = restrictedEvidence();

    observed.invocations[0].displayArguments = JSON.stringify({ value: args });

    assert(restrictedCheck(observed).some(error => error.includes('Cannot verify web_open target')), JSON.stringify(args));
  }

  assert(restrictedCheck(restrictedEvidence(), '').some(error => error.includes('Invalid allowed opened URL')));
});

const localeSearchCheck = (searches: { args: Record<string, unknown>; status?: string; operationStatus?: string; operationName?: string }[]) => {
  const observed = evidence();

  for (const [index, search] of searches.entries()) {
    const id = `search-${index}`;

    observed.invocations.push({ id, functionName: 'web_search', status: search.status ?? 'completed',
      displayArguments: JSON.stringify({ value: search.args }) });

    if (search.operationStatus !== 'missing') {
      observed.operations.push({ toolInvocationId: id, operation: search.operationName ?? 'web_search',
        status: search.operationStatus ?? 'accepted', result: JSON.stringify({ results: [] }) });
    }
  }

  const errors: string[] = [];

  validateScenarioEvidence({ id: 'locale-french', requiredTools: ['web_search', 'web_open'], requiredLanguage: 'fr' },
    answer(), observed, errors);

  return errors;
};

test('a strict first locale search cannot hide a later completed search with relaxed language filters', () => {
  const strict = { language: 'fr', filterByLanguage: true };

  for (const args of [{ language: 'fr' }, { language: 'fr', filterByLanguage: false },
  { language: 'de', filterByLanguage: true }]) {
    assert(localeSearchCheck([{ args: strict }, { args }]).some(error => error.includes('strict fr language')), JSON.stringify(args));
  }
});

test('all completed locale searches may refine queries while preserving strict filters', () => {
  const strict = { language: 'fr', filterByLanguage: true };

  assert.deepEqual(localeSearchCheck([{ args: { ...strict, query: 'première recherche' } },
  { args: { ...strict, query: 'recherche affinée' } },
  { args: { language: 'en' }, status: 'failed', operationStatus: 'failed' }]), []);
});

test('each completed locale search must have its own accepted canonical search operation', () => {
  const strict = { language: 'fr', filterByLanguage: true };

  for (const change of [{ operationStatus: 'failed' }, { operationStatus: 'reserved' },
  { operationStatus: 'missing' }, { operationName: 'web_open' }]) {
    assert(localeSearchCheck([{ args: strict }, { args: strict, ...change }])
      .some(error => error.includes('strict fr language')), JSON.stringify(change));
  }
});

const canonicalSearch = (query: string): Record<string, unknown> => ({ query, topic: 'general', searchDepth: 'basic', maxResults: 3,
  language: 'fr', filterByLanguage: true });

function searchOperation(id: string, request: Record<string, unknown>) {
  const canonicalSearchRequest = JSON.stringify(request);

  return { toolInvocationId: id, runId: 'run', conversationId: 'conversation', userId: 'user', operation: 'web_search', status: 'accepted',
    canonicalSearchRequest, requestHash: createHash('sha256').update(canonicalSearchRequest).digest('hex'),
    result: JSON.stringify({ results: [], searchConstraints: { language: 'en', filterByLanguage: false } }) };
}

function refinementEvidence(): QualityEvidence {
  const observed = evidence();

  observed.invocations.push(
    { id: 'parent', functionName: 'web_search', status: 'completed', displayArguments: JSON.stringify({ value: canonicalSearch('première recherche') }) },
    { id: 'child', functionName: 'web_search', status: 'completed',
      displayArguments: JSON.stringify({ value: { query: 'recherche affinée', basedOnInvocationId: 'parent' } }) });
  observed.operations.push(searchOperation('parent', canonicalSearch('première recherche')), searchOperation('child', canonicalSearch('recherche affinée')));

  return observed;
}

function refinementCheck(observed: QualityEvidence): string[] {
  const errors: string[] = [];

  validateScenarioEvidence({ id: 'canonical-search-locale', requiredTools: ['web_search', 'web_open'], requiredLanguage: 'fr' },
    answer(), observed, errors);

  return errors;
}

test('a completed parent-bound refinement qualifies actual fingerprinted scoped arguments rather than compact display or result constraints', () => {
  assert.deepEqual(refinementCheck(refinementEvidence()), []);
});

test('canonical refinement evidence rejects missing, ambiguous, mismatched and cross-scope operation rows', () => {
  for (const patch of [{ status: 'reserved' }, { operation: 'web_open' }, { toolInvocationId: 'another' },
  { runId: 'other-run' }, { userId: 'other-user' }, { conversationId: 'other-conversation' },
  { requestHash: 'a'.repeat(64) }, { canonicalSearchRequest: null }, { canonicalSearchRequest: {} }]) {
    const observed = refinementEvidence();

    Object.assign(observed.operations.at(-1)!, patch);

    assert(refinementCheck(observed).some(error => error.includes('Parent-bound search')), JSON.stringify(patch));
  }

  for (const mutate of [
    (observed: QualityEvidence) => { observed.scope = undefined; },
    (observed: QualityEvidence) => { observed.operations.push({ ...observed.operations.at(-1)! }); },
    (observed: QualityEvidence) => { observed.invocations.push({ ...observed.invocations.at(-1)! }); },
    (observed: QualityEvidence) => { observed.invocations.reverse(); },
    (observed: QualityEvidence) => { observed.invocations[1].status = 'failed'; },
    (observed: QualityEvidence) => { observed.operations[1].canonicalSearchRequest = null; },
  ]) {
    const observed = refinementEvidence();

    mutate(observed);

    assert(refinementCheck(observed).some(error => error.includes('Parent-bound search')));
  }
});

test('matching fingerprints cannot legitimize malformed canonical requests or a changed child query or setting', () => {
  for (const patch of [{ query: 'different query' }, { topic: undefined }, { searchDepth: 'deep' }, { maxResults: 1.5 },
  { startDate: '2026-02-31' }, { startDate: day.endDate, endDate: day.startDate }, { filterByLanguage: 'true' },
  { includeDomains: ['https://example.org/'] }, { unknown: true }, { language: 'en' }, { filterByLanguage: false }]) {
    const observed = refinementEvidence();

    Object.assign(observed.operations.at(-1)!, searchOperation('child', { ...canonicalSearch('recherche affinée'), ...patch }));

    assert(refinementCheck(observed).some(error => error.includes('Parent-bound search')), JSON.stringify(patch));
  }

  for (const args of [{ query: 'recherche affinée', basedOnInvocationId: 'unknown' },
  { query: 'recherche affinée', basedOnInvocationId: 'child' },
  { query: 'recherche affinée', basedOnInvocationId: 'parent', language: 'fr', filterByLanguage: true }]) {
    const observed = refinementEvidence();

    observed.invocations.at(-1)!.displayArguments = JSON.stringify({ value: args });

    assert(refinementCheck(observed).some(error => error.includes('Parent-bound search')), JSON.stringify(args));
  }
});

test('forged result constraints never replace an absent canonical request, strict flag or parent settings', () => {
  const observed = refinementEvidence();

  observed.operations.at(-1)!.result = JSON.stringify({ searchConstraints: { language: 'fr', filterByLanguage: true }, results: [] });
  observed.operations.at(-1)!.canonicalSearchRequest = undefined;

  assert(refinementCheck(observed).some(error => error.includes('strict fr language')));

  for (const id of ['parent', 'child']) {
    const query = id === 'parent' ? 'première recherche' : 'recherche affinée';

    Object.assign(observed.operations.find(row => row.toolInvocationId === id)!, searchOperation(id, { ...canonicalSearch(query), filterByLanguage: false }));
  }

  assert(refinementCheck(observed).some(error => error.includes('strict fr language')));
});

test('non-parent legacy search receipts retain their display-argument contract without trusting new or old result constraints', () => {
  const observed = refinementEvidence();

  observed.invocations.pop();
  observed.operations.pop();
  observed.operations.at(-1)!.canonicalSearchRequest = 'forged legacy metadata';
  observed.operations.at(-1)!.requestHash = 'bad';

  assert.deepEqual(refinementCheck(observed), []);
});

test('fresh-news date checks accept canonical refinements and reject changed date scope even when a parent already qualifies', () => {
  const news = () => {
    const observed = refinementEvidence();

    for (const id of ['parent', 'child']) {
      const query = id === 'parent' ? 'première recherche' : 'recherche affinée';
      const request = { query, topic: 'news', searchDepth: 'basic', maxResults: 3, ...day, filterByPublishedDate: true };

      Object.assign(observed.operations.find(row => row.toolInvocationId === id)!, searchOperation(id, request));

      if (id === 'parent') observed.invocations[1].displayArguments = JSON.stringify({ value: request });
    }

    return observed;
  };
  const inspect = (observed: QualityEvidence) => {
    const errors: string[] = [];
    const reviewed = { ...review(), reviewedAnswer: newsAnswer().message.content[0].text };

    validateScenarioEvidence({ id: 'canonical-news', freshNews: true, requiredTools: ['web_search', 'web_open'] },
      newsAnswer(), observed, errors, day, reviewed);

    return errors;
  };

  assert.deepEqual(inspect(news()), []);

  for (const patch of [{ filterByPublishedDate: false }, { startDate: day.endDate, endDate: '2026-10-22' }, { topic: 'general' }]) {
    const observed = news();
    const request = JSON.parse(String(observed.operations.at(-1)!.canonicalSearchRequest));

    Object.assign(observed.operations.at(-1)!, searchOperation('child', { ...request, ...patch }));

    assert(inspect(observed).some(error => error.includes('Parent-bound search')), JSON.stringify(patch));
  }
});

test('all citations must match authorized captures even when another citation is valid', () => {
  const errors = check(answer(`[valid](${url}) and [invented](https://example.org/unobserved)`));

  assert(errors.some(error => error.includes('unobserved URL: https://example.org/unobserved')));
  assert(errors.some(error => error.includes('lacks matching recorded cited-source metadata: https://example.org/unobserved')));
});

test('Spanish outgoing link is insufficient until its destination is actually opened and cited', () => {
  const spanish = url.replace('/en-US/', '/es/');
  const observed = evidence();

  observed.captures = [{ ...capture(), links: [{ id: 'link_8', url: spanish }] }];

  const errors = check(answer(`[MDN Español](${spanish})`, [source(capture(), false)]), observed, 'locale-spanish', ['web_open', 'web_find']);

  assert(errors.some(error => error.includes('unobserved URL')));
  assert(errors.some(error => error.includes('No Spanish MDN')));
  assert(errors.includes('Missing completed web_find'));

  const translated = capture('spanish', spanish);

  assert.deepEqual(check(answer(`[MDN](${spanish})`, [source(translated)]), evidence([translated]), 'locale-spanish-direct'), []);
});

test('fragment normalization and canonical Markdown parsing preserve legitimate observed citations', () => {
  const page = capture('page', 'https://example.com/a_(b)#observed');
  const result = answer('[inline](https://example.com/a_(b)#other) and [reference][1]\n\n[1]: https://example.com/a_(b)', [source(page)]);

  assert.deepEqual(check(result, evidence([page])), []);
});

test('empty answers and no-citation answers do not qualify a citation scenario', () => {
  assert(check(answer('No evidence.', [source(capture(), false)])).includes('Answer has no web citation'));
  assert(check(undefined as unknown as ReturnType<typeof answer>, { invocations: [], attempts: [], operations: [], captures: [] }).length > 0);
});

test('citation metadata must match source identity, tool identity, URL, kind, timestamp and cited flag', () => {
  for (const change of [{ sourceRef: 'other' }, { toolInvocationId: 'other' }, { url: 'https://example.org/' },
  { observedKind: 'search_result' }, { observedAt: 'yesterday' }, { citedInAnswer: false }]) {
    const result = answer();

    Object.assign(result.message.webSources.entries[0], change);

    assert(check(result).some(error => error.includes('matching recorded cited-source metadata')), JSON.stringify(change));
  }
});

test('uncited metadata cannot claim cited status and missing metadata cannot pass', () => {
  const other = capture('other', 'https://example.org/other');
  const errors = check(answer(`[Source](${url})`, [source(), source(other)]), evidence([capture(), other]));

  assert(errors.includes('Incorrect citedInAnswer flag: other'));
  assert(check(answer(`[Source](${url})`, [])).some(error => error.includes('matching recorded cited-source metadata')));
});

test('captures from another Run or conversation and unaccepted captures are unauthorized', () => {
  for (const change of [{ scope: { runId: 'other', conversationId: 'conversation' } },
  { scope: { runId: 'run', conversationId: 'other' } },
  { scope: { runId: 'run', conversationId: 'conversation', userId: 'other' } }, { toolInvocationId: 'unknown' }]) {
    const observed = evidence();

    Object.assign(observed.captures[0] as object, change);

    assert(check(answer(), observed).some(error => error.includes('Capture lacks accepted invocation or answer scope')));
  }

  const observed = evidence();

  observed.operations[0].status = 'failed';

  assert(check(answer(), observed).some(error => error.includes('Capture lacks accepted invocation')));
});

test('a capture must actually appear in its accepted raw tool result', () => {
  const observed = evidence();

  observed.operations[0].result = JSON.stringify({ ...window(), sourceRef: 'other' });

  assert(check(answer(), observed).some(error => error.includes('Capture lacks accepted invocation')));
});

test('required calls use completed canonical invocations with matching execution evidence', () => {
  const observed = evidence();

  observed.invocations[0].status = 'failed';

  assert(check(answer(), observed).includes('Missing completed web_open'));
  observed.invocations[0].status = 'completed';
  observed.operations[0].toolInvocationId = 'different';

  assert(check(answer(), observed).includes('Missing execution evidence for completed web_open'));
});

test('search-only controls reject even failed attempts to use a forbidden opening tool', () => {
  for (const status of ['completed', 'failed', 'started']) {
    const observed = evidence();

    observed.invocations[0].status = status;

    const errors: string[] = [];

    validateScenarioEvidence({ id: 'search-only-control', requiredTools: [], forbiddenTools: ['web_open'] }, answer(), observed, errors);

    assert(errors.includes('Unexpected web_open invocation for this scenario'));
  }
});

test('snippet-only controls accept cited discoveries and reject opened-page evidence', () => {
  const page = { ...capture('discovery'), kind: 'search_result' };
  const observed = evidence([page]);

  observed.invocations[0].functionName = 'web_search';
  observed.operations[0].operation = 'web_search';
  observed.operations[0].result = JSON.stringify({ resultType: 'search_discovery', results: [{
      sourceRef: page.id, url: page.url, observedKind: 'search_result', snippet: page.content, pageOpened: false,
      suggestedNextAction: { tool: 'web_open', arguments: { sourceRef: page.id } },
    }] });

  assert.deepEqual(check(answer(`[Source](${url})`, [source(page)]), observed, 'english-snippets-only', ['web_search']), []);
  observed.invocations.push({ id: 'second-search', functionName: 'web_search', status: 'failed' });

  assert(check(answer(`[Source](${url})`, [source(page)]), observed, 'english-snippets-only', ['web_search'])
    .includes('Snippet-only scenario exceeded the requested single search'));
  assert(check(answer(), evidence(), 'english-snippets-only').includes('Snippet-only scenario unexpectedly contains opened-page evidence'));
});

test('an English opening scenario must cite its opened evidence, not only an unrelated search result', () => {
  const other = capture('other', 'https://example.org/unrelated');

  assert(check(answer(`[Source](${url})`, [source(other, false)]), evidence([other]), 'search-open-english')
    .includes('No opened page cited after English search'));
});

test('local find and cached open count without falsely requiring a paid operation', () => {
  const observed = evidence();

  for (const functionName of ['web_find', 'web_open']) {
    observed.invocations.push({ id: functionName, functionName, status: 'completed', displayResult: JSON.stringify({ value: { sourceRef: 'page' } }) });
  }

  assert.deepEqual(check(answer(), observed, 'map-repeat-1', ['web_open', 'web_find']), []);
});

test('recorded-link following uses a completed follow invocation and canonical extraction operation', () => {
  const observed = evidence();

  observed.invocations[0].functionName = 'web_follow_link';

  assert.deepEqual(check(answer(), observed, 'recorded-link', ['web_follow_link']), []);
});

test('Firecrawl fallback must belong to the completed opening invocation', () => {
  const errors: string[] = [];
  const observed = evidence();

  observed.attempts.push({ provider: 'firecrawl', status: 'accepted', toolInvocationId: 'unrelated' });
  validateScenarioEvidence({ id: 'fallback', requiredTools: ['web_open'], fallback: true }, answer(), observed, errors);

  assert.deepEqual(errors, ['No accepted real Firecrawl fallback attempt for a completed web_open']);
  observed.attempts[1].toolInvocationId = 'open-page';

  const corrected: string[] = [];

  validateScenarioEvidence({ id: 'fallback', requiredTools: ['web_open'], fallback: true }, answer(), observed, corrected);

  assert.deepEqual(corrected, []);
});

test('conflicting-source synthesis requires both independent opened sources to be cited', () => {
  const other = capture('other', 'https://example.org/conventions');
  const observed = evidence([capture(), other]);

  assert(check(answer(`[Source](${url})`, [source(), source(other, false)]), observed, 'conflicting-definitions')
    .includes('Fewer than two independent opened source domains cited'));
  assert.deepEqual(check(answer(`[Source](${url}) [Other](${other.url})`, [source(), source(other)]), observed, 'conflicting-definitions'), []);
});

test('correct news interval and an opened old page cannot masquerade as fresh-news qualification', () => {
  const observed = newsEvidence();

  assert(check(newsAnswer(), observed, 'fresh-news', ['web_search', 'web_open']).some(error => error.includes('requires reviewed publication-date')));

  const oldReview = review();

  oldReview.publication!.dateText = 'August 20, 2026';
  oldReview.publication!.quote = 'Published August 20, 2026.';

  const errors = check(newsAnswer(), observed, 'fresh-news', ['web_search', 'web_open'], oldReview);

  assert(errors.includes('Reviewed publication date does not match the requested day'));
});

test('publication and claim quotes must appear in the cited opened raw window shown to model', () => {
  assert.deepEqual(check(newsAnswer(), newsEvidence(), 'fresh-news', ['web_search', 'web_open'], review()), []);

  const observed = newsEvidence();

  observed.operations[0].result = JSON.stringify({ ...window(), content: 'Only navigation was shown.' });

  assert(check(newsAnswer(), observed, 'fresh-news', ['web_search', 'web_open'], review()).some(error => error.includes('quote missing')));
});

test('search snippets, unrelated evidence and display projections cannot support an opened-page claim', () => {
  const observed = newsEvidence();

  observed.operations[0].result = JSON.stringify({ ...window(), content: 'No claim or date in this window.' });
  observed.invocations[0].displayResult = JSON.stringify({ value: window() });
  observed.operations[1].result = JSON.stringify({ results: [{ ...window(), sourceRef: 'search-only' }] });

  assert.equal(check(newsAnswer(), observed, 'fresh-news', ['web_search', 'web_open'], review()).filter(error => error.includes('quote missing')).length, 2);
});

test('reviewed answer claim must exist and a failed or incorrect search interval stays failed', () => {
  const observed = newsEvidence();

  observed.invocations[1].status = 'failed';

  let errors = check(answer(), observed, 'fresh-news', ['web_search', 'web_open'], review());

  assert(errors.includes('No successful news search with the requested date interval'));
  assert(errors.some(error => error.includes('Reviewed claim is absent')));
  observed.invocations[1].status = 'completed';
  observed.invocations[1].displayArguments = JSON.stringify({ value: { topic: 'news', startDate: day.startDate, endDate: day.startDate } });
  errors = check(newsAnswer(), observed, 'fresh-news', ['web_search', 'web_open'], review());

  assert(errors.includes('No successful news search with the requested date interval'));
});

test('verified publication date and supported headline cannot override a recorded quotation failure', () => {
  const checked = review();

  checked.failures = ['The quoted sentence changes pick-me-up to pick-up.'];

  assert.deepEqual(check(newsAnswer(), newsEvidence(), 'fresh-news', ['web_search', 'web_open'], checked),
    ['Recorded independent review failure: The quoted sentence changes pick-me-up to pick-up.']);
});


test('Spanish search qualification requires accepted strict Spanish search arguments', () => {
  const spanish = capture('spanish', url.replace('/en-US/', '/es/'));
  const result = answer(`[MDN](${spanish.url})`, [source(spanish)]);
  const missing = 'Every completed Spanish search must have accepted execution evidence and strict language filtering';
  const observed = evidence([spanish]);

  assert(check(result, observed, 'locale-spanish').includes(missing));

  const invocation = { id: 'search', functionName: 'web_search', status: 'completed',
    displayArguments: JSON.stringify({ value: { language: 'es', filterByLanguage: true } }) };
  const operation = { toolInvocationId: 'search', operation: 'web_search', status: 'accepted' };

  observed.invocations.push(invocation);
  observed.operations.push(operation);

  assert.deepEqual(check(result, observed, 'locale-spanish'), []);

  for (const args of [{ language: 'en', filterByLanguage: true }, { language: 'es', filterByLanguage: false },
  { language: 'es' }, { filterByLanguage: true }]) {
    invocation.displayArguments = JSON.stringify({ value: args });
    assert(check(result, observed, 'locale-spanish').includes(missing), JSON.stringify(args));
  }

  invocation.displayArguments = JSON.stringify({ value: { language: 'es', filterByLanguage: true } });
  invocation.status = 'failed';

  assert(check(result, observed, 'locale-spanish').includes(missing));
  invocation.status = 'completed';
  operation.status = 'failed';

  assert(check(result, observed, 'locale-spanish').includes(missing));
});

test('opening a legacy Spanish URL does not qualify a citation to another search-result URL', () => {
  const spanish = url.replace('/en-US/', '/es/');
  const opened = capture('legacy', spanish.replace('/Reference/Global_Objects/', '/Referencia/Objetos_globales/'));
  const discovered = { ...capture('modern', spanish), kind: 'search_result', toolInvocationId: 'search' };
  const observed = evidence([opened]);

  observed.captures.push(discovered);
  observed.invocations.push({ id: 'search', functionName: 'web_search', status: 'completed',
    displayArguments: JSON.stringify({ value: { language: 'es', filterByLanguage: true } }) });
  observed.operations.push({ toolInvocationId: 'search', operation: 'web_search', status: 'accepted',
    result: JSON.stringify({ resultType: 'search_discovery', results: [{ ...window(discovered), pageOpened: false }] }) });

  const wrongCitation = answer(`[MDN](${spanish})`, [source(opened, false), source(discovered)]);
  const missing = 'No Spanish MDN page opened and cited; answer language and claim support require separate review';

  assert.deepEqual(check(wrongCitation, observed, 'locale-spanish', ['web_search', 'web_open']), [missing]);

  const openedCitation = answer(`[MDN](${opened.url})`, [source(opened), source(discovered, false)]);

  assert.deepEqual(check(openedCitation, observed, 'locale-spanish', ['web_search', 'web_open']), []);
});

const germanQuote = 'Gibt ein neues Array zurück, das die Ergebnisse des Aufrufs einer Funktion auf jedes Element im anrufenden Array enthält.';
const germanClaim = '`map()` gibt ein neues Array mit den Ergebnissen einer Funktion für jedes Element zurück.';
const ianaQuote = '* [Reserved Top Level DNS Names](/go/rfc2606) (RFC 2606)';

function reviewedCase(text: string, quote: string, pageUrl = url) {
  const page = { ...capture('page', pageUrl), content: quote };
  const result = answer(`${text} [Source](${pageUrl})`, [source(page)]);
  const checked: QualityReview = {
    reviewedAnswer: result.message.content[0].text,
    claims: [{ sourceRef: page.id, quote, answerExcerpt: text }],
    completion: { kind: 'substantive', claimIndex: 0 },
  };

  return { page, result, observed: evidence([page]), checked };
}

test('malformed shown IANA text cannot qualify reviewed quotes or RFC support through string coercion', () => {
  const fixture = reviewedCase('Reserved Top Level DNS Names (RFC 2606).', ianaQuote, 'https://www.iana.org/domains/example');

  assert.deepEqual(check(fixture.result, fixture.observed, 'anthropic', ['web_open'], fixture.checked), []);
  fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), content: [ianaQuote] });

  const errors = check(fixture.result, fixture.observed, 'anthropic', ['web_open'], fixture.checked);

  assert(errors.includes('Shown IANA evidence contains invalid text content'));
  assert(errors.some(error => error.includes('Reviewed quote missing')));
  assert(errors.some(error => error.includes('RFC 2606')));
});

test('supported German limitations remain truthful but do not qualify the original explanation task', () => {
  const fixture = reviewedCase('Die Seite ist auf Deutsch, aber die Belege erklären map nicht.',
    'Dieser Inhalt wurde automatisch aus dem Englischen übersetzt.');

  fixture.checked.completion = { kind: 'limitation' };

  assert.deepEqual(check(fixture.result, fixture.observed, 'locale-german-find', ['web_open'], fixture.checked), []);
  assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked)
    .includes('locale-german qualification requires independently reviewed substantive task completion'));
});

test('original German task completion requires a valid reviewed claim index', () => {
  const fixture = reviewedCase(germanClaim, germanQuote);

  for (const completion of [undefined, null, { kind: 'substantive' }, { kind: 'unknown', claimIndex: 0 },
    { kind: 'substantive', claimIndex: -1 }, { kind: 'substantive', claimIndex: 0.5 },
    { kind: 'substantive', claimIndex: '0' }, { kind: 'substantive', claimIndex: 1 },
    { kind: 'substantive', claimIndex: Number.MAX_SAFE_INTEGER + 1 }]) {
    fixture.checked.completion = completion as typeof fixture.checked.completion;
    assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked)
      .includes('locale-german qualification requires independently reviewed substantive task completion'), JSON.stringify(completion));
  }
});

test('original German substantive completion accepts actual find context or cached windows without requiring a tool name', () => {
  for (const functionName of ['web_find', 'web_open']) {
    const fixture = reviewedCase(germanClaim, germanQuote);

    fixture.page.content = `Navigation\nArray.prototype.map()\n${germanQuote}\nUnread detail.`;
    fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), startLine: 1, endLine: 1, content: 'Navigation' });
    fixture.observed.invocations.push({ id: 'read', functionName, status: 'completed' });

    const identity = { sourceRef: fixture.page.id, url: fixture.page.url, observedKind: fixture.page.kind };
    const returned = functionName === 'web_find'
      ? { ...identity, matches: [{ line: 2, text: 'Array.prototype.map()', followingContext: { startLine: 3, endLine: 3, content: germanQuote } }] }
      : { ...identity, startLine: 3, endLine: 3, content: germanQuote };
    const observed = { ...fixture.observed, reads: [{ captureId: 'page', toolInvocationId: 'read', runId: 'run', result: JSON.stringify(returned) }] };

    assert.deepEqual(check(fixture.result, observed, 'locale-german', ['web_open'], fixture.checked), []);
    fixture.observed.invocations[1].status = 'failed';

    assert(check(fixture.result, observed, 'locale-german', ['web_open'], fixture.checked).some(error => error.includes('quote missing')));
  }
});

test('completion attestation cannot bypass unread, forged, stale or independently rejected substantive claims', () => {
  const fixture = reviewedCase(germanClaim, germanQuote);

  fixture.result.message.content[0].text = `Navigation ist vorhanden. ${fixture.result.message.content[0].text}`;
  fixture.checked.reviewedAnswer = fixture.result.message.content[0].text;
  fixture.checked.claims.unshift({ sourceRef: 'page', quote: 'Navigation', answerExcerpt: 'Navigation ist vorhanden.' });
  fixture.checked.completion = { kind: 'substantive', claimIndex: 1 };
  fixture.page.content = `Navigation\n${germanQuote}`;
  fixture.observed.operations[0].result = JSON.stringify(window(fixture.page));

  assert.deepEqual(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked), []);
  fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), content: 'Navigation' });

  assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked).some(error => error.includes('quote missing')));
  fixture.observed.operations[0].result = JSON.stringify(window(fixture.page));
  fixture.checked.claims[1].quote = 'An invented definition.';

  assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked).some(error => error.includes('quote missing')));
  fixture.checked.claims[1].quote = germanQuote;
  fixture.checked.reviewedAnswer = 'A different answer.';

  assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked).includes('Reviewed answer does not match the exact final answer'));
  fixture.checked.reviewedAnswer = fixture.result.message.content[0].text;
  fixture.checked.failures = ['The selected quote describes flatMap rather than map.'];

  assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked).some(error => error.includes('Recorded independent review failure')));
});

test('retained Claude RFC-number failure is rejected despite valid observed citation metadata', () => {
  const fixture = reviewedCase('Reserved Top Level DNS Names (RFC 2602).', ianaQuote, 'https://www.iana.org/domains/example');
  const other = capture('other', 'https://example.org/valid');

  fixture.result.message.content[0].text += ` [Other valid citation](${other.url})`;
  fixture.result.message.webSources.entries.push(source(other));

  const additional = evidence([other]);

  fixture.observed.captures.push(other);
  fixture.observed.invocations.push(...additional.invocations);
  fixture.observed.operations.push(...additional.operations);
  fixture.checked.reviewedAnswer = fixture.result.message.content[0].text;

  assert.deepEqual(check(fixture.result, fixture.observed), []);
  assert(check(fixture.result, fixture.observed, 'anthropic', ['web_open'], fixture.checked)
    .some(error => error.includes('RFC 2602')));
});

test('Claude RFC precision uses shown cited IANA text, not an unread full capture', () => {
  const fixture = reviewedCase('Reserved Top Level DNS Names (RFC 2606).', ianaQuote, 'https://www.iana.org/domains/example');

  assert.deepEqual(check(fixture.result, fixture.observed, 'anthropic', ['web_open'], fixture.checked), []);
  fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), content: 'Example domains are reserved.' });

  assert(check(fixture.result, fixture.observed, 'anthropic', ['web_open'], fixture.checked)
    .some(error => error.includes('RFC 2606')));
});

test('German and Claude qualification require independently reviewed exact final answer and claim witnesses', () => {
  const fixture = reviewedCase(germanClaim, germanQuote);

  for (const id of ['locale-german', 'locale-german-find', 'anthropic']) {
    assert(check(fixture.result, fixture.observed, id).some(error => error.includes('requires independent claim-support review')));
    assert(check(fixture.result, fixture.observed, id, ['web_open'], { claims: [] })
      .some(error => error.includes('requires independent claim-support review')));

    const stale = { ...fixture.checked, reviewedAnswer: 'Another answer.' };

    assert(check(fixture.result, fixture.observed, id, ['web_open'], stale)
      .some(error => error.includes('Reviewed answer does not match')));
  }
});

test('retained German unsupported-window answer cannot use a quote hidden in the full capture', () => {
  const fixture = reviewedCase(germanClaim, germanQuote, url.replace('/en-US/', '/de/'));

  fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), content: 'Arrays sind veränderbar. Array-Kopiervorgänge erzeugen flache Kopien.' });

  assert.deepEqual(check(fixture.result, fixture.observed), []);
  assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked)
    .some(error => error.includes('quote missing')));
});

test('review quotes cannot borrow a different sourceRef, URL or capture kind from a shown window', () => {
  const fixture = reviewedCase(germanClaim, germanQuote);

  for (const changed of [{ sourceRef: 'different' }, { url: 'https://example.org/other' }, { observedKind: 'search_result' }]) {
    fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), ...changed });
    assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked)
      .some(error => error.includes('quote missing')), JSON.stringify(changed));
  }
});

test('forged review text, absent answer excerpts and independent semantic failures remain failures', () => {
  const fixture = reviewedCase(germanClaim, germanQuote);

  for (const change of [{ quote: 'This quotation was never returned.' }, { quote: '' }, { answerExcerpt: 'Absent claim.' }, { answerExcerpt: '' }]) {
    const checked = { ...fixture.checked, claims: [{ ...fixture.checked.claims[0], ...change }] };

    assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], checked).length > 0, JSON.stringify(change));
  }

  fixture.checked.failures = ['The quoted navigation does not support the claimed map behavior.'];

  assert(check(fixture.result, fixture.observed, 'locale-german', ['web_open'], fixture.checked)
    .some(error => error.includes('Recorded independent review failure')));
});

test('German witnesses may use exact cached-open and find results but never display-only projections', () => {
  for (const functionName of ['web_open', 'web_find']) {
    const fixture = reviewedCase(germanClaim, germanQuote);

    fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), content: 'Only navigation was opened.' });

    const result = functionName === 'web_find'
      ? { sourceRef: 'page', url: fixture.page.url, observedKind: 'extracted_page', matches: [{ line: 120, text: germanQuote }] }
      : { ...window(fixture.page), startLine: 120, endLine: 120 };

    fixture.observed.invocations.push({ id: 'read', functionName, status: 'completed', displayResult: JSON.stringify({ value: result }) });

    const observed: QualityEvidence & { reads: Record<string, unknown>[] } = { ...fixture.observed,
      reads: [{ captureId: 'page', toolInvocationId: 'read', runId: 'run', result: JSON.stringify(result) }] };

    assert.deepEqual(check(fixture.result, observed, 'locale-german', ['web_open'], fixture.checked), []);
    delete observed.reads[0].result;

    assert(check(fixture.result, observed, 'locale-german', ['web_open'], fixture.checked).some(error => error.includes('quote missing')));
  }
});

test('failed calls and non-read invocations cannot provide cached semantic witnesses', () => {
  const fixture = reviewedCase(germanClaim, germanQuote);

  fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), content: 'Navigation only.' });

  const invocation = { id: 'read', functionName: 'web_find', status: 'failed' };

  fixture.observed.invocations.push(invocation);

  const observed = { ...fixture.observed, reads: [{ captureId: 'page', toolInvocationId: 'read', runId: 'run',
      result: JSON.stringify({ sourceRef: 'page', url: fixture.page.url, observedKind: 'extracted_page', matches: [{ text: germanQuote }] }) }] };

  assert(check(fixture.result, observed, 'locale-german', ['web_open'], fixture.checked).some(error => error.includes('quote missing')));
  invocation.status = 'completed';
  invocation.functionName = 'web_search';

  assert(check(fixture.result, observed, 'locale-german', ['web_open'], fixture.checked).some(error => error.includes('quote missing')));
});

test('German review can use an exact bounded method definition returned as find following context', () => {
  const fixture = reviewedCase(germanClaim, germanQuote);

  fixture.page.content = `Navigation\nArray.prototype.map()\n${germanQuote}\nUnshown neighboring detail.`;
  fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), content: 'Navigation only.' });
  fixture.observed.invocations.push({ id: 'read', functionName: 'web_find', status: 'completed' });

  const result = { sourceRef: 'page', url: fixture.page.url, observedKind: fixture.page.kind,
    matches: [{ line: 2, text: 'Array.prototype.map()', followingContext: { startLine: 3, endLine: 3, content: germanQuote } }] };
  const observed = { ...fixture.observed, reads: [{ captureId: 'page', toolInvocationId: 'read', runId: 'run', result: JSON.stringify(result) }] };

  assert.deepEqual(check(fixture.result, observed, 'locale-german', ['web_open'], fixture.checked), []);

  for (const followingContext of [undefined, { startLine: 2, endLine: 2, content: germanQuote },
    { startLine: 3, endLine: 4, content: germanQuote }, { startLine: 3.5, endLine: 3.5, content: germanQuote },
    { startLine: 3, endLine: 3, content: 'Forged definition.' }, { startLine: 3, endLine: 3, content: 'x'.repeat(1001) }]) {
    observed.reads[0].result = JSON.stringify({ ...result, matches: [{ ...result.matches[0], followingContext }] });
    assert(check(fixture.result, observed, 'locale-german', ['web_open'], fixture.checked).some(error => error.includes('quote missing')), JSON.stringify(followingContext));
  }
});

test('cached read witnesses require same-Run completed read identity and exact capture results', () => {
  for (const change of [{ runId: 'other' }, { captureId: 'other' }, { toolInvocationId: 'missing' },
  { result: JSON.stringify({ ...window(), sourceRef: 'other', content: germanQuote }) },
  { result: JSON.stringify({ sourceRef: 'page', matches: [{ text: germanQuote }] }) },
  { result: JSON.stringify({ ...window(), url: 'https://example.org/other', matches: [{ text: germanQuote }] }) }]) {
    const fixture = reviewedCase(germanClaim, germanQuote);

    fixture.observed.operations[0].result = JSON.stringify({ ...window(fixture.page), content: 'Navigation only.' });
    fixture.observed.invocations.push({ id: 'read', functionName: 'web_find', status: 'completed' });

    const observed = { ...fixture.observed, reads: [{ captureId: 'page', toolInvocationId: 'read', runId: 'run',
        result: JSON.stringify({ sourceRef: 'page', url: fixture.page.url, observedKind: 'extracted_page', matches: [{ text: germanQuote }] }), ...change }] };

    assert(check(fixture.result, observed, 'locale-german', ['web_open'], fixture.checked).some(error => error.includes('quote missing')), JSON.stringify(change));
  }
});
