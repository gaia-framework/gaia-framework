import assert from 'node:assert/strict';
import { it as test } from 'mocha';
import { validateScenarioEvidence, type QualityEvidence, type QualityReview, type QualityScenario } from '../../acceptance/web/support/quality/WebQualityEvidence.ts';

const startUrl = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/flatMap';
const targetUrl = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
const scope = { runId: 'run', conversationId: 'conversation', userId: 'user' };
const link = { id: 'link_7', url: targetUrl, text: 'Array.prototype.map()' };
const targetText = 'map creates a new array by calling a function for every element.';
const finalText = `${targetText} [MDN](${targetUrl})`;
const dateRange = { startDate: '2026-10-20', endDate: '2026-10-21' };
const scenario: QualityScenario = { id: 'related-page-german', requiredTools: ['web_open', 'web_follow_link'],
  requiresClaimReview: true, requireSubstantiveMap: true, requiredRecovery: { startUrl, targetUrl } };

function fixture() {
  const start = { id: 'related', scope, toolInvocationId: 'open-related', kind: 'extracted_page', url: startUrl,
    observedAt: '2026-10-20T12:00:00Z', content: 'This page explains flatMap.', links: [link] };
  const target = { id: 'target', scope, toolInvocationId: 'follow-target', kind: 'extracted_page', url: targetUrl,
    observedAt: '2026-10-20T12:00:01Z', content: targetText, links: [] };
  const window = (page: typeof start | typeof target) => ({ sourceRef: page.id, url: page.url,
    observedKind: page.kind, observedAt: page.observedAt, startLine: 1, endLine: 1, totalLines: 1,
    content: page.content, links: page.links });
  const startWindow = { ...window(start), suggestedRelatedAction: { tool: 'web_follow_link',
      arguments: { sourceRef: start.id, linkId: link.id } } };
  const targetWindow = window(target);
  const evidence: QualityEvidence = { scope,
    invocations: [
      { id: start.toolInvocationId, functionName: 'web_open', status: 'completed', displayArguments: { value: { url: startUrl } } },
      { id: target.toolInvocationId, functionName: 'web_follow_link', status: 'completed',
        displayArguments: JSON.stringify({ value: { sourceRef: start.id, linkId: link.id } }) },
    ],
    attempts: [],
    operations: [
      { toolInvocationId: start.toolInvocationId, operation: 'web_open', status: 'accepted', result: startWindow },
      { toolInvocationId: target.toolInvocationId, operation: 'web_open', status: 'accepted', result: targetWindow },
    ], captures: [start, target], reads: [],
  };
  const result = { runId: scope.runId, message: { conversationId: scope.conversationId,
      content: [{ type: 'text', text: finalText }], webSources: { version: 1, entries: [
          { sourceRef: target.id, url: target.url, toolInvocationId: target.toolInvocationId,
            observedKind: target.kind, observedAt: target.observedAt, citedInAnswer: true },
        ] } } };
  const review: QualityReview = { reviewedAnswer: finalText,
    claims: [{ sourceRef: target.id, quote: targetText, answerExcerpt: targetText }],
    completion: { kind: 'substantive', claimIndex: 0 } };

  return { evidence, result, review, start, target, startWindow, targetWindow };
}

type Fixture = ReturnType<typeof fixture>;

function check(observed = fixture(), selected: QualityScenario = scenario, review: QualityReview | undefined = observed.review) {
  const errors: string[] = [];

  validateScenarioEvidence(selected, observed.result, observed.evidence, errors, dateRange, review);

  return errors;
}

test('a generic related-page scenario qualifies an accepted visible-link follow and reviewed target passages', () => {
  assert.deepEqual(check(), []);
});

const rejected: [string, (value: Fixture) => void][] = [
  ['a directly opened target in place of link recovery', value => { value.evidence.invocations[1].functionName = 'web_open'; }],
  ['a follow using a different source handle', value => { value.evidence.invocations[1].displayArguments = { value: { sourceRef: 'other', linkId: link.id } }; }],
  ['a follow using a forged link handle', value => { value.evidence.invocations[1].displayArguments = { value: { sourceRef: 'related', linkId: 'link_99' } }; }],
  ['a private full-capture link never returned to the model', value => {
    value.startWindow.links = [];
    delete (value.startWindow as Record<string, unknown>).suggestedRelatedAction;
  }],
  ['a hint without its recorded visible link', value => { value.startWindow.links = []; }],
  ['a forged visible link absent from the immutable capture', value => { value.start.links = []; }],
  ['a forged hint source', value => { value.startWindow.suggestedRelatedAction.arguments.sourceRef = 'other'; }],
  ['a forged hint link', value => { value.startWindow.suggestedRelatedAction.arguments.linkId = 'link_99'; }],
  ['a hint naming a different tool', value => { value.startWindow.suggestedRelatedAction.tool = 'web_open'; }],
  ['a follow without accepted execution', value => { value.evidence.operations[1].status = 'failed'; }],
  ['a noncompleted follow', value => { value.evidence.invocations[1].status = 'failed'; }],
  ['a target capture created by a different invocation', value => { value.target.toolInvocationId = 'other'; }],
  ['a foreign-run target capture', value => { value.target.scope = { ...scope, runId: 'other' }; }],
  ['a follow ordered before the initial extraction', value => { value.evidence.invocations.reverse(); }],
  ['a target observed before its related page', value => {
    value.target.observedAt = '2026-10-20T11:00:00Z';
    value.targetWindow.observedAt = value.target.observedAt;
    value.result.message.webSources.entries[0].observedAt = value.target.observedAt;
  }],
  ['a different first extracted page', value => {
    value.start.url = targetUrl;
    value.startWindow.url = targetUrl;
  }],
  ['a follow producing a different target URL', value => {
    value.target.url = `${targetUrl}/other`;
    value.targetWindow.url = value.target.url;
    value.result.message.webSources.entries[0].url = value.target.url;
  }],
  ['a target capture not returned by that accepted follow', value => { value.targetWindow.sourceRef = 'other'; }],
  ['reordered batch results instead of the single extraction result contract', value => { value.evidence.operations[1].result = { results: [value.targetWindow, value.startWindow] }; }],
  ['an unshown substantive quote hidden in the target capture', value => { value.targetWindow.content = 'Other content.'; }],
  ['an invalid physical window for the initial page', value => { value.startWindow.startLine = 2; }],
  ['an alias URL in a visible link', value => { value.startWindow.links = [{ ...link, url: `${targetUrl}#description` }]; }],
  ['duplicate invocation handles', value => { value.evidence.invocations.push({ ...value.evidence.invocations[1] }); }],
];

for (const [name, mutate] of rejected) {
  test(`recovery qualification rejects ${name}`, () => {
    const value = fixture();

    mutate(value);

    assert(check(value).length > 0, name);
  });
}

test('the recorded visible link is sufficient without the optional navigation hint', () => {
  const value = fixture();

  delete (value.startWindow as Record<string, unknown>).suggestedRelatedAction;

  assert.deepEqual(check(value), []);
});

test('recovery cannot borrow cited-source identity from another capture of the target URL', () => {
  const value = fixture();
  const later = { ...value.target, id: 'later-target', toolInvocationId: 'open-target-again' };

  value.evidence.captures.push(later);
  value.evidence.invocations.push({ id: later.toolInvocationId, functionName: 'web_open', status: 'completed' });
  value.evidence.operations.push({ toolInvocationId: later.toolInvocationId, operation: 'web_open', status: 'accepted',
    result: { ...value.targetWindow, sourceRef: later.id } });
  value.result.message.webSources.entries[0].sourceRef = later.id;
  value.result.message.webSources.entries[0].toolInvocationId = later.toolInvocationId;

  assert(check(value).length > 0);
});

test('substantive recovery completion must cite the recovered target rather than the starting related page', () => {
  const value = fixture();
  const text = `${value.start.content} [Related](${startUrl}) ${finalText}`;

  value.result.message.content[0].text = text;
  value.result.message.webSources.entries.push({ sourceRef: value.start.id, url: value.start.url,
    toolInvocationId: value.start.toolInvocationId, observedKind: value.start.kind,
    observedAt: value.start.observedAt, citedInAnswer: true });
  value.review.reviewedAnswer = text;
  value.review.claims.unshift({ sourceRef: value.start.id, quote: value.start.content, answerExcerpt: value.start.content });
  value.review.completion = { kind: 'substantive', claimIndex: 0 };

  assert(check(value).some(error => error.includes('Recovery requires')));
  value.review.completion = { kind: 'substantive', claimIndex: 1 };

  assert.deepEqual(check(value), []);
});

test('recovery does not depend on unordered operation or capture export rows', () => {
  const value = fixture();

  value.evidence.operations.reverse();
  value.evidence.captures.reverse();

  assert.deepEqual(check(value), []);
});

function addCachedLinkRead(value: Fixture, runId = scope.runId, afterFollow = false) {
  const shown = structuredClone(value.startWindow);

  value.startWindow.links = [];
  delete (value.startWindow as Record<string, unknown>).suggestedRelatedAction;

  const readInvocation = { id: 'read-related', functionName: 'web_open', status: 'completed',
    displayArguments: { value: { sourceRef: value.start.id } } };

  value.evidence.invocations.splice(afterFollow ? 2 : 1, 0, readInvocation);
  value.evidence.reads = [{ captureId: value.start.id, toolInvocationId: readInvocation.id, runId, result: shown }];
}

test('a current-run cached read may show the recorded link before the accepted follow', () => {
  const value = fixture();

  addCachedLinkRead(value);

  assert.deepEqual(check(value), []);
});

for (const [name, runId, afterFollow] of [
  ['a foreign-run read', 'other', false], ['a read after the follow', scope.runId, true],
] as const) {
  test(`recovery qualification rejects link authority from ${name}`, () => {
    const value = fixture();

    addCachedLinkRead(value, runId, afterFollow);

    assert(check(value).length > 0);
  });
}

test('generic claim-review and substantive-map flags preserve exact-answer and independent completion gates', () => {
  const selected: QualityScenario = { id: 'other-provider-map', requiredTools: [], requiresClaimReview: true, requireSubstantiveMap: true };
  const value = fixture();

  assert.deepEqual(check(value, selected), []);
  value.review.reviewedAnswer = `${finalText} changed`;

  assert(check(value, selected).includes('Reviewed answer does not match the exact final answer'));
  value.review.reviewedAnswer = finalText;
  value.review.completion = { kind: 'limitation' };

  assert(check(value, selected).some(error => error.includes('substantive task completion')));
  delete value.review.completion;

  assert(check(value, selected).some(error => error.includes('substantive task completion')));
});

test('substantive-map and recovery flags cannot bypass the exact final-answer claim review', () => {
  for (const flag of [{ requireSubstantiveMap: true }, { requiredRecovery: { startUrl, targetUrl } }]) {
    const value = fixture();

    delete value.review.reviewedAnswer;

    assert(check(value, { id: 'generic-review', requiredTools: [], ...flag }).some(error => error.includes('exact final answer')));
  }
});

test('generic fresh-news qualification requires the requested search interval, shown date, and exact final-answer review', () => {
  const value = fixture();
  const newsScenario: QualityScenario = { id: 'provider-news', requiredTools: [], freshNews: true };

  assert(check(value, newsScenario).some(error => error.includes('successful news search')));
  value.evidence.invocations.unshift({ id: 'news-search', functionName: 'web_search', status: 'completed',
    displayArguments: { value: { topic: 'news', ...dateRange, filterByPublishedDate: true } } });
  value.evidence.operations.unshift({ toolInvocationId: 'news-search', operation: 'web_search', status: 'accepted', result: { results: [] } });
  value.target.content = `Published October 20, 2026.\n${targetText}`;
  value.targetWindow.content = value.target.content;
  value.targetWindow.endLine = 2;
  value.targetWindow.totalLines = 2;
  value.review.publication = { sourceRef: value.target.id, dateText: 'October 20, 2026', quote: 'Published October 20, 2026.' };

  assert.deepEqual(check(value, newsScenario), []);
  delete value.review.reviewedAnswer;

  assert(check(value, newsScenario).some(error => error.includes('exact final answer')));
});

function publicationCheck(dateText: string, quote: string, requestedDay = '2026-10-21', change?: (value: Fixture) => void) {
  const value = fixture();
  const dates = { startDate: requestedDay, endDate: requestedDay };

  value.evidence.invocations.unshift({ id: 'news-search', functionName: 'web_search', status: 'completed',
    displayArguments: { value: { topic: 'news', ...dates, filterByPublishedDate: true } } });
  value.evidence.operations.unshift({ toolInvocationId: 'news-search', operation: 'web_search', status: 'accepted', result: { results: [] } });
  value.target.content = `${quote}\n${targetText}`;
  value.targetWindow.content = value.target.content;
  value.targetWindow.endLine = value.targetWindow.totalLines = value.target.content.split('\n').length;
  value.review.publication = { sourceRef: value.target.id, dateText, quote };
  change?.(value);

  const errors: string[] = [];

  validateScenarioEvidence({ id: 'localized-publication', requiredTools: [], freshNews: true },
    value.result, value.evidence, errors, dates, value.review);

  return errors;
}

test('the actual visible Spanish publication date qualifies without an ISO replacement witness', () => {
  assert.deepEqual(publicationCheck('21 de octubre de 2026', 'Publicado el 21 de octubre de 2026.'), []);
});

test('explicit English, Spanish, German, French and Portuguese calendar forms match the exact requested day', () => {
  for (const dateText of ['October 21, 2026', '21st Oct 2026', '21 de octubre de 2026',
    '21. Oktober 2026', '21 octobre 2026', '21 de outubro de 2026', '2026-10-21']) {
    assert.deepEqual(publicationCheck(dateText, `Publication: ${dateText}.`), [], dateText);
  }

  for (const [dateText, requested] of [['1er février 2026', '2026-02-01'], ['21. März 2026', '2026-03-21'],
  ['21 de março de 2026', '2026-03-21'], ['21 août 2026', '2026-08-21'], ['21 de diciembre de 2026', '2026-12-21']]) {
    assert.deepEqual(publicationCheck(dateText, `Publication: ${dateText}.`, requested), [], dateText);
  }
});

test('calendar validation rejects overflow instead of accepting Date.parse rollover', () => {
  for (const [dateText, requested] of [['February 29, 2026', '2026-03-01'], ['February 30, 2024', '2024-03-01'],
  ['April 31, 2026', '2026-05-01'], ['2026-02-29', '2026-03-01'], ['31 de abril de 2026', '2026-05-01']]) {
    assert(publicationCheck(dateText, `Published ${dateText}.`, requested).length > 0, dateText);
  }

  assert.deepEqual(publicationCheck('29 de febrero de 2024', 'Publicado el 29 de febrero de 2024.', '2024-02-29'), []);
  assert(publicationCheck('29 février 1900', 'Publication: 29 février 1900.', '1900-03-01').length > 0);
  assert.deepEqual(publicationCheck('29 février 2000', 'Publication: 29 février 2000.', '2000-02-29'), []);
});

test('partial, ambiguous, relative, oversized and non-calendar date witnesses cannot qualify', () => {
  for (const [dateText, requested] of [['October 2026', '2026-10-01'], ['2026', '2026-01-01'], ['October 21', '2001-10-21'],
  ['10/21/2026', '2026-10-21'], ['21/10/26', '2026-10-21'], ['Today', '2026-10-21'],
  ['21 de inexistente de 2026', '2026-10-21'], ['21th October 2026', '2026-10-21'],
  ['0000-10-21', '0000-10-21'], ['2026-00-21', '2026-10-21'], ['2026-13-21', '2026-10-21'],
  ['2026-10-00', '2026-10-21'], ['2026-10-32', '2026-10-21'], [`${' '.repeat(300)}October 21, 2026`, '2026-10-21']]) {
    assert(publicationCheck(dateText, `Published ${dateText}.`, requested).length > 0, dateText);
  }
});

test('an update-only date cannot replace an older original publication in supported locales', () => {
  for (const [dateText, quote] of [
    ['October 21, 2026', 'Published October 20, 2026. Updated October 21, 2026.'],
    ['21 de octubre de 2026', 'Publicado el 20 de octubre de 2026. Actualizado el 21 de octubre de 2026.'],
    ['21. Oktober 2026', 'Veröffentlicht: 20. Oktober 2026. Zuletzt aktualisiert am 21. Oktober 2026.'],
    ['21 octobre 2026', 'Publié le 20 octobre 2026. Mis à jour le 21 octobre 2026.'],
    ['21 de outubro de 2026', 'Publicado em 20 de outubro de 2026. Atualizado em 21 de outubro de 2026.'],
    ['October 21, 2026', 'Last updated on\nOctober 21, 2026.'],
  ]) assert(publicationCheck(dateText, quote).length > 0, quote);

  assert.deepEqual(publicationCheck('October 20, 2026', 'Published October 20, 2026. Updated October 21, 2026.', '2026-10-20'), []);
});

test('localized calendar parsing keeps exact visible quote, requested-day and independent-review requirements', () => {
  const dateText = '21 de octubre de 2026';
  const quote = `Publicado el ${dateText}.`;

  assert(publicationCheck(dateText, quote, '2026-10-22').length > 0);
  assert(publicationCheck('2026-10-21', quote).length > 0);
  assert(publicationCheck(dateText, quote, '2026-10-21', value => {
    value.targetWindow.content = 'An older publication date was shown.';
  }).some(error => error.includes('quote missing')));
  assert(publicationCheck(dateText, quote, '2026-10-21', value => {
    value.review.failures = ['The shown date is an update date; the original publication is unverified.'];
  }).some(error => error.includes('Recorded independent review failure')));
});

const firstFindText = 's.extend(iterable)';
const findRecoveryScenario = { id: 'find-recovery-french', requiredTools: ['web_find'],
  requiresClaimReview: true, requiredFindRecovery: firstFindText };

function findRecoveryFixture() {
  const value = fixture();
  const content = 'List operations.\ns.extend\nExtend appends the iterable elements to the list.';

  value.target.content = content;
  value.targetWindow.content = 'List operations.';
  value.targetWindow.totalLines = 3;

  const claim = 'Extend appends the iterable elements to the list.';

  value.result.message.content[0].text = `${claim} [MDN](${targetUrl})`;
  value.review.reviewedAnswer = value.result.message.content[0].text;
  value.review.claims = [{ sourceRef: value.target.id, quote: claim, answerExcerpt: claim }];

  const find = (id: string, text: string) => ({ id, functionName: 'web_find', status: 'completed',
    displayArguments: { value: { sourceRef: value.target.id, text } }, displayResult: { value: { sourceRef: value.target.id } } });

  value.evidence.invocations.push(find('find-miss', firstFindText), find('find-short', 'extend'));

  const identity = { sourceRef: value.target.id, url: value.target.url, observedKind: value.target.kind };
  const miss = { ...identity, matches: [], suggestedNextAction: { tool: 'web_find',
      arguments: { sourceRef: value.target.id, text: 'extend' } } };
  const match = { ...identity, matches: [{ line: 2, text: 's.extend', followingContext: {
        startLine: 3, endLine: 3, content: claim } }, { line: 3, text: claim }] };

  value.evidence.reads = [
    { captureId: value.target.id, toolInvocationId: 'find-miss', runId: scope.runId, result: miss },
    { captureId: value.target.id, toolInvocationId: 'find-short', runId: scope.runId, result: match },
  ];

  return { ...value, miss, match };
}

test('no-match recovery requires the exact first query, private hint, subsequent find and reviewed shown match', () => {
  assert.deepEqual(check(findRecoveryFixture(), findRecoveryScenario), []);
});

const invalidFindRecovery: [string, (value: ReturnType<typeof findRecoveryFixture>) => void][] = [
  ['missing first hint', value => { delete (value.miss as Record<string, unknown>).suggestedNextAction; }],
  ['missing private first read', value => { value.evidence.reads!.shift(); }],
  ['compact-display-only hint', value => {
    value.evidence.invocations[2].displayResult = { value: structuredClone(value.miss) };
    delete (value.miss as Record<string, unknown>).suggestedNextAction;
  }],
  ['mismatched hinted source', value => { value.miss.suggestedNextAction.arguments.sourceRef = 'other'; }],
  ['mismatched hinted text', value => { value.miss.suggestedNextAction.arguments.text = 'append'; }],
  ['hint naming a different tool', value => { value.miss.suggestedNextAction.tool = 'web_open'; }],
  ['different first query', value => { value.evidence.invocations[2].displayArguments = { value: { sourceRef: 'target', text: 'append' } }; }],
  ['noncompleted first find', value => { value.evidence.invocations[2].status = 'failed'; }],
  ['nonempty first matches', value => { (value.miss as Record<string, unknown>).matches = value.match.matches; }],
  ['incorrect invocation order', value => { value.evidence.invocations.splice(2, 2, value.evidence.invocations[3], value.evidence.invocations[2]); }],
  ['foreign-run first read', value => { value.evidence.reads![0].runId = 'other'; }],
  ['missing follow read', value => { value.evidence.reads!.pop(); }],
  ['foreign-run follow read', value => { value.evidence.reads![1].runId = 'other'; }],
  ['noncompleted follow find', value => { value.evidence.invocations[3].status = 'failed'; }],
  ['duplicate follow invocation', value => { value.evidence.invocations.push({ ...value.evidence.invocations[3] }); }],
  ['mismatched follow source', value => { value.evidence.invocations[3].displayArguments = { value: { sourceRef: 'other', text: 'extend' } }; }],
  ['mismatched follow text', value => { value.evidence.invocations[3].displayArguments = { value: { sourceRef: 'target', text: 'append' } }; }],
  ['no positive follow matches', value => { value.match.matches = []; }],
  ['forged follow match', value => { value.match.matches[0].text = 'Forged match'; }],
  ['claim shown only by the initial open', value => {
    value.targetWindow.content = value.target.content;
    value.targetWindow.endLine = 3;
    value.match.matches = [{ line: 2, text: 's.extend' } as typeof value.match.matches[number]];
  }],
  ['same-URL different capture identity', value => {
    value.evidence.captures.push({ ...value.target, id: 'other' });
    value.evidence.reads![1].captureId = 'other';
  }],
];

for (const [name, mutate] of invalidFindRecovery) {
  test(`no-match recovery rejects ${name}`, () => {
    const value = findRecoveryFixture();

    mutate(value);

    assert(check(value, findRecoveryScenario).some(error => error.includes('Find recovery')), name);
  });
}

test('the no-match recovery flag alone requires review bound to the exact final answer', () => {
  const value = findRecoveryFixture();

  delete value.review.reviewedAnswer;

  assert(check(value, { id: 'find-control', requiredTools: [], requiredFindRecovery: firstFindText })
    .some(error => error.includes('exact final answer')));
});
