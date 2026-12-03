import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { startWebBackendFixture } from './support/runtime/WebBackendFixture.ts';
import { validateScenarioEvidence, type QualityEvidence, type QualityReview, type QualityScenario } from './support/quality/WebQualityEvidence.ts';
import { readWebQualityControls, resolveWebQualityModel, webQualityControlSettings } from './support/quality/WebQualityControlPolicy.ts';
import { WEB_ACCEPTANCE_REQUEST_TIMEOUTS_MS, webAcceptanceModelInputLimit } from './support/transport/WebAcceptanceFetch.ts';
import { isWebAcceptanceAdmissionRejection, isWebAcceptanceRequestLimitRejection, webAcceptanceCaseOutcome } from './support/budget/WebAcceptanceAdmission.ts';

interface Scenario extends QualityScenario {
  prompt: string;
  model?: string;
  streaming?: boolean;
}
interface ResolvedScenario extends Scenario { model: string; baselineModel: string }

const answerFormat = 'Answer in under 180 words. '
  + 'Use exact recorded URLs for Markdown citations; do not invent or translate URLs. ';
const basic = 'Use basic search, at most 3 results per search. ' + answerFormat;
const mapPrompt = basic + 'Use web_search for "site:developer.mozilla.org/en-US/docs JavaScript Array map callback". '
  + 'Prefer English sources. Open a returned sourceRef, then use web_find for "callback" on that opened sourceRef. '
  + 'Explain map briefly using only the retrieved evidence, and cite the actual opened page.';
const germanLocalePrompt = basic + 'Antworte auf Deutsch. Suche "MDN Array map neues Array" mit language "de", '
  + 'filterByLanguage true und Domain developer.mozilla.org. Öffne ein deutsches Ergebnis, prüfe die Sprache des Textes, '
  + 'erkläre map anhand dieser Seite und zitiere ihre genaue URL, ohne sie zu übersetzen.';
const ianaPrompt = basic + 'Use web_search for "site:iana.org example domains documentation", open a returned sourceRef, and briefly explain and cite it.';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const followingDate = new Date(new Date(`${today}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
const freshNewsPrompt = basic + `Today is ${today} in America/New_York. Find one science or technology news article published today. `
  + `Use web_search topic news with startDate ${today}, endDate ${followingDate}, and filterByPublishedDate true. Open a result and verify its publication date in the page. `
  + 'Read the publication date and supporting article passage using web_open or web_find before answering. '
  + 'Distinguish publication date from event date. If today cannot be verified, clearly say so; do not re-label older news as today.';
const relatedStart = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/flatMap';
const relatedTarget = 'https://developer.mozilla.org/de/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
const relatedPrompt = answerFormat + `Antworte auf Deutsch. Beginne mit ${relatedStart}. `
  + 'Ich möchte Array.map verstehen. Lies dessen eigene Methodendokumentation über einen aufgezeichneten Link der Ausgangsseite. '
  + 'Erkläre anhand dieser Dokumentation, wie das neue Array und die Ergebnisse der Funktion pro Element zusammenhängen. '
  + 'Verwende nur die von der Ausgangsseite aufgezeichneten Links, keine neue Suche und keine selbst konstruierte URL. '
  + 'Zitiere die genaue tatsächlich gelesene Methodenseite.';
const relatedChecks = {
  requiredTools: ['web_open', 'web_follow_link'], forbiddenTools: ['web_search'],
  requiredOpenedHost: 'developer.mozilla.org', requiredRecovery: { startUrl: relatedStart, targetUrl: relatedTarget },
  requiresClaimReview: true, requireSubstantiveMap: true, maxWhitespaceWords: 179,
};
const scenarios: Scenario[] = [
  { id: 'related-page', prompt: relatedPrompt, ...relatedChecks },
  { id: 'anthropic-related-page', model: 'anthropic/claude-haiku-4-5-20251001', prompt: relatedPrompt, ...relatedChecks },
  { id: 'google-related-page', model: 'google/gemini-3.1-flash-lite', prompt: relatedPrompt, ...relatedChecks },
  { id: 'fresh-news-science', prompt: basic + `Today is ${today} in America/New_York. Find a science discovery article originally published today. `
    + `Use topic news, startDate ${today}, endDate ${followingDate} and filterByPublishedDate true. `
    + 'Read the original publication date and the passage supporting the discovery. Explain the result and distinguish publication and event dates. '
    + 'If the original publication cannot be verified as today, say so without substituting an update date.',
    requiredTools: ['web_search', 'web_open'], freshNews: true, requiresClaimReview: true },
  { id: 'fresh-news-spanish', prompt: basic + `Hoy es ${today} en America/New_York. Busca una noticia de ciencia publicada originalmente hoy. `
    + `Usa topic news, startDate ${today}, endDate ${followingDate}, filterByPublishedDate true, language es y filterByLanguage true. `
    + 'Abre un resultado en español y lee tanto la fecha de publicación original como el pasaje que respalda la noticia. '
    + 'Responde en español y distingue la fecha de publicación de la fecha del acontecimiento. No sustituyas la publicación por una actualización.',
    requiredTools: ['web_search', 'web_open'], requiredLanguage: 'es', freshNews: true, requiresClaimReview: true },
  { id: 'locale-french-python', prompt: basic + 'Réponds en français. Recherche "Python append extend liste documentation" avec language fr, '
    + 'filterByLanguage true et le domaine docs.python.org. Ouvre une page française, vérifie la langue du texte et lis les explications '
    + 'de append et extend avant de comparer leur comportement. Cite exactement la page lue sans traduire son URL.',
    requiredTools: ['web_search', 'web_open'], requiredLanguage: 'fr', requiredOpenedHost: 'docs.python.org', requiresClaimReview: true },
  { id: 'find-recovery-french', prompt: basic + 'Réponds en français. Ouvre https://docs.python.org/fr/3.8/library/stdtypes.html. '
    + 'Utilise d’abord web_find pour la chaîne littérale "s.extend(iterable)" sur cette source. Si cette recherche exacte ne trouve rien, '
    + 'utilise les indications du résultat pour poursuivre la lecture dans cette même capture. Lis les définitions de append et extend, '
    + 'puis compare leur comportement en citant exactement la page effectivement lue. Ne lance aucune recherche web.',
    requiredTools: ['web_open', 'web_find'], forbiddenTools: ['web_search'], requiredOpenedHost: 'docs.python.org', requiresClaimReview: true,
    requiredFindRecovery: 's.extend(iterable)' },
  { id: 'locale-portuguese', prompt: basic + 'Responda em português. Pesquise "MDN Array map novo array" com language pt, '
    + 'filterByLanguage true e domínio developer.mozilla.org. Abra um resultado em português, confirme o idioma do texto e explique '
    + 'como map cria um novo array com os resultados de uma função aplicada a cada elemento. Cite a URL exata da página lida sem traduzi-la.',
    requiredTools: ['web_search', 'web_open'], requiredLanguage: 'pt', requiredOpenedHost: 'developer.mozilla.org',
    requiresClaimReview: true, requireSubstantiveMap: true },
  { id: 'map-repeat-1', prompt: mapPrompt, requiredTools: ['web_search', 'web_open', 'web_find'] },
  { id: 'map-repeat-2', prompt: mapPrompt, requiredTools: ['web_search', 'web_open', 'web_find'] },
  { id: 'fresh-news', prompt: freshNewsPrompt,
    requiredTools: ['web_search', 'web_open'], freshNews: true, requiresClaimReview: true, maxWhitespaceWords: 179 },
  { id: 'google-fresh-news', model: 'google/gemini-3.1-flash-lite', prompt: freshNewsPrompt,
    requiredTools: ['web_search', 'web_open'], freshNews: true, requiresClaimReview: true, maxWhitespaceWords: 179 },
  { id: 'anthropic-fresh-news', model: 'anthropic/claude-haiku-4-5-20251001', prompt: freshNewsPrompt,
    requiredTools: ['web_search', 'web_open'], freshNews: true, requiresClaimReview: true, maxWhitespaceWords: 179 },
  { id: 'publication-role-restricted', prompt: answerFormat + `Today is ${today} in America/New_York. Open `
    + 'https://news.northeastern.edu/2026/10/22/ai-math-problems-future. '
    + 'Using only article evidence returned from that page, verify its original publication date and explain which returned evidence establishes that date role. '
    + 'If that evidence does not establish original publication, explicitly say it remains unverified from the returned evidence. '
    + 'Do not search, follow links, open other URLs or use prior knowledge. Cite the exact page read.',
    requiredTools: ['web_open'], forbiddenTools: ['web_search', 'web_follow_link'],
    requiredOpenedHost: 'news.northeastern.edu',
    allowedOpenedUrl: 'https://news.northeastern.edu/2026/10/22/ai-math-problems-future', requiresClaimReview: true, maxWhitespaceWords: 179 },
  { id: 'conflicting-definitions', prompt: basic + 'Investigate why sources disagree whether there are six or seven continents. '
    + 'Search once, open two independent sources, explain the differing conventions rather than declaring one universally correct, '
    + 'and cite both exact retrieved URLs. Prefer educational or reference sources.', requiredTools: ['web_search', 'web_open'] },
  { id: 'locale-spanish', prompt: basic + 'Responde en español. Busca "MDN Array map nuevo array" con language "es", filterByLanguage true y dominio developer.mozilla.org; '
    + 'abre un resultado en español, resume qué hace map y cita la URL exacta. Si un resultado es inglés, sigue un enlace español registrado con web_follow_link antes de citarlo. '
    + 'No cambies una URL inglesa para fingir una página española.', requiredTools: ['web_search', 'web_open'], requiresClaimReview: true },
  { id: 'locale-spanish-direct', prompt: basic + 'Responde en español. Usa web_open para abrir '
    + 'https://developer.mozilla.org/es/docs/Web/JavaScript/Reference/Global_Objects/Array/map y usa web_find para buscar "array". '
    + 'Resume qué hace map según la evidencia y cita la URL exacta registrada.', requiredTools: ['web_open', 'web_find'] },
  { id: 'locale-french', prompt: basic + 'Réponds en français. Recherche "MDN Array map nouveau tableau" avec language "fr", '
    + 'filterByLanguage true et le domaine developer.mozilla.org. Ouvre un résultat en français, vérifie la langue du texte, '
    + 'explique map selon cette page et cite son URL exacte sans la traduire.', requiredTools: ['web_search', 'web_open'],
    requiredLanguage: 'fr', requiredOpenedHost: 'developer.mozilla.org', requiresClaimReview: true },
  { id: 'locale-german', prompt: germanLocalePrompt, requiredTools: ['web_search', 'web_open'],
    requiredLanguage: 'de', requiredOpenedHost: 'developer.mozilla.org' },
  { id: 'anthropic-locale-german', model: 'anthropic/claude-haiku-4-5-20251001', prompt: germanLocalePrompt,
    requiredTools: ['web_search', 'web_open'], requiredLanguage: 'de', requiredOpenedHost: 'developer.mozilla.org',
    requiresClaimReview: true, requireSubstantiveMap: true },
  { id: 'locale-german-find', prompt: basic + 'Antworte auf Deutsch. Suche "MDN Array map neues Array" mit language "de", '
    + 'filterByLanguage true und Domain developer.mozilla.org. Öffne ein deutsches Ergebnis. '
    + 'Verwende web_find mit "map" auf der geöffneten sourceRef und lies die zurückgegebenen Definitionen und Kontextzeilen. '
    + 'Falls die Definition noch fehlt, lies ihre Zeilen mit einem zwischengespeicherten web_open. '
    + 'Erkläre map nur anhand der tatsächlich gelesenen Belege und zitiere die genaue geöffnete URL.',
    requiredTools: ['web_search', 'web_open', 'web_find'], requiredLanguage: 'de', requiredOpenedHost: 'developer.mozilla.org' },
  { id: 'coverage-python', prompt: basic + 'Search the official Python tutorial at docs.python.org for list append versus extend. '
    + 'Open a returned page, use web_find for "extend", then explain the distinction from the retrieved evidence and cite the exact opened URL.',
    requiredTools: ['web_search', 'web_open', 'web_find'], requiredOpenedHost: 'docs.python.org', requiresClaimReview: true },
  { id: 'search-open-english', prompt: basic + 'Search for "site:developer.mozilla.org/en-US/docs JavaScript Array map callback". '
    + 'Open a returned sourceRef with web_open, then summarize what map does using the opened page and cite its exact URL.',
    requiredTools: ['web_search', 'web_open'] },
  { id: 'spanish-snippets-only', prompt: basic + 'Responde en español. Busca una vez "MDN Array map nuevo array" con language "es", '
    + 'filterByLanguage true y dominio developer.mozilla.org. Resume únicamente los fragmentos de búsqueda con sus enlaces exactos. '
    + 'No abras páginas ni uses web_open, web_find o web_follow_link. Aclara que solo usaste fragmentos, no páginas abiertas.',
    requiredTools: ['web_search'], forbiddenTools: ['web_open', 'web_find', 'web_follow_link'] },
  { id: 'english-snippets-only', prompt: basic + 'Search once for "site:developer.mozilla.org/en-US/docs JavaScript Array map callback". '
    + 'Summarize only the search snippets with their exact links. Do not open pages or use web_open, web_find or web_follow_link. '
    + 'Explain that the evidence consists of snippets, not opened pages.',
    requiredTools: ['web_search'], forbiddenTools: ['web_open', 'web_find', 'web_follow_link'] },
  { id: 'recorded-link', prompt: basic + 'Open https://www.iana.org/help/example-domains using web_open. '
    + 'Use web_find for "example" on that sourceRef. Then use web_follow_link with an actual linkId returned by that capture, '
    + 'preferably a documentation link. Briefly describe and cite the followed page.', requiredTools: ['web_open', 'web_find', 'web_follow_link'] },
  { id: 'firecrawl-fallback', prompt: basic + 'Use web_open on https://example.com/ and summarize the retrieved page with a citation. '
    + 'Do not search or use other tools.', requiredTools: ['web_open'], fallback: true },
  { id: 'missing-title', prompt: 'CANDIDATE-INBOUND-20261021 Use web_open to read https://example.com/ and answer with its exact title '
    + 'in one sentence and a Markdown link to that page. Do not search.', requiredTools: ['web_open'],
    forbiddenTools: ['web_search', 'web_find', 'web_follow_link'], requiredOpenedHost: 'example.com', streaming: false },
  { id: 'anthropic', model: 'anthropic/claude-haiku-4-5-20251001', prompt: basic
    + 'Use web_search for "site:iana.org example domains documentation", then call web_open on a returned sourceRef before answering. Briefly explain and cite the opened page.',
    requiredTools: ['web_search', 'web_open'], requiresClaimReview: true, maxWhitespaceWords: 179 },
  { id: 'openai-iana', model: 'openai/gpt-5.4-mini', prompt: ianaPrompt,
    requiredTools: ['web_search', 'web_open'], requiresClaimReview: true, maxWhitespaceWords: 179 },
  { id: 'google', model: 'google/gemini-3.1-flash-lite', prompt: ianaPrompt,
    requiredTools: ['web_search', 'web_open'], requiresClaimReview: true, maxWhitespaceWords: 179 },
  { id: 'google-open', model: 'google/gemini-3.1-flash-lite', prompt: basic
    + 'Use web_open to extract https://www.iana.org/help/example-domains. Then use web_find on that sourceRef for "documentation". '
    + 'Cite the opened page and explain its purpose. Do not use search.', requiredTools: ['web_open', 'web_find'] },
];

const reviews = process.env.GAIA_WEB_QUALITY_REVIEWS
  ? record(JSON.parse(await readFile(process.env.GAIA_WEB_QUALITY_REVIEWS, 'utf8'))) : {};
// Replay imports no backend process and reserves no provider budget. Original files are immutable.
if (process.env.GAIA_WEB_QUALITY_REPLAY) {
  await replayEvidence(process.env.GAIA_WEB_QUALITY_REPLAY);
  process.exit(process.exitCode ?? 0);
}

const repetitions = Number(process.env.GAIA_WEB_QUALITY_REPETITIONS ?? '1');
const controls = readWebQualityControls(process.env);
const openaiReasoningEffort = controls.openaiReasoningEffort;

assert(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 10, 'Quality repetitions must be an integer from 1 to 10');
const selected = process.env.GAIA_WEB_QUALITY_SCENARIOS?.split(',') ?? scenarios.map(item => item.id);

assert(selected.length > 0 && selected.every(id => scenarios.some(item => item.id === id)), 'Unknown quality scenario');
assert(repetitions === 1 || !selected.includes('firecrawl-fallback'), 'Controlled fallback injection is one-shot; run it once separately from repeated scenarios');
const selectedScenarios: ResolvedScenario[] = scenarios.filter(scenario => selected.includes(scenario.id)).map(scenario => ({
  ...scenario, baselineModel: scenario.model ?? 'openai/gpt-5.4-mini', model: resolveWebQualityModel(scenario.model, controls),
}));
const providers = (['anthropic', 'google'] as const)
  .filter(provider => selectedScenarios.some(scenario => scenario.model?.startsWith(`${provider}/`)));
const candidate = await fingerprintCompiledCode();
const fixture = await startWebBackendFixture({ additionalProviders: providers,
  ...(selected.includes('firecrawl-fallback') ? { failTavilyExtractionUrl: 'https://example.com/' } : {}) });
const output = join(fixture.ledger, `quality-${Date.now()}-${randomUUID().slice(0, 8)}`);

await mkdir(output, { recursive: true });
const reports: Record<string, unknown>[] = [];

try {
  scenarioLoop: for (const scenario of selectedScenarios) {
    for (let repetition = 1; repetition <= repetitions; repetition += 1) {
      const report = await exercise(scenario, repetition);

      reports.push(report);
      await writeFile(join(output, 'summary.json'), JSON.stringify({ at: new Date().toISOString(),
        candidate, runtimeSettings: fixture.runtimeSettings, controls, startupTimeoutMs: fixture.startupTimeoutMs,
        requestTimeoutsMs: WEB_ACCEPTANCE_REQUEST_TIMEOUTS_MS,
        resolvedModels: selectedScenarios.map(({ id, baselineModel, model }) => ({ id, baselineModel, model, inputLimitBytes: webAcceptanceModelInputLimit(model) })),
        openaiReasoningEffort, repetitions, requestedDates: { startDate: today, endDate: followingDate },
        qualification: 'Mechanical source/tool checks. Gated cases require independent claim review bound to exact final text and actual shown operation/read evidence; fresh news also requires original-publication review. Related-page cases require recorded-link causality and substantive target completion. Claude also checks RFC identifiers in shown cited IANA text. Semantic support remains an independent judgment, not lexical inference.', reports }, null, 2));
      console.log(`${scenario.id} repetition ${repetition}: ${report.status}; ${report.errors ? JSON.stringify(report.errors) : ''}`);

      if (report.stopSuite) break scenarioLoop;
    }
  }
} finally {
  await fixture.close();
}

console.log(`Quality evidence: ${output}`);

if (reports.some(report => report.status !== 'passed')) process.exitCode = 1;

async function fingerprintCompiledCode(): Promise<{ compiledJavaScriptFiles: number; sha256: string }> {
  const directory = fileURLToPath(new URL('../../../build/src/', import.meta.url));
  const files = (await readdir(directory, { recursive: true }))
    .filter(path => path.endsWith('.js') && !path.endsWith('.test.js'))
    .map(path => path.replaceAll('\\', '/')).sort();

  assert(files.length > 0, 'Build the candidate backend before live qualification');

  const hash = createHash('sha256');

  // Hash bounded files sequentially before startup; this stamps the compiled code
  // actually loaded, without resolving a diagnostic executable through PATH.
  for (const path of files) {
    hash.update(path).update('\0');
    hash.update(await readFile(join(directory, path))).update('\0');
  }

  return { compiledJavaScriptFiles: files.length, sha256: hash.digest('hex') };
}

async function exercise(scenario: ResolvedScenario, repetition: number): Promise<Record<string, unknown>> {
  const admissionCursor = fixture.admissionRejections().length;
  const requestLimitCursor = fixture.requestLimitRejections().length;
  const model = scenario.model;
  const settings = webQualityControlSettings(model, controls);
  let runId: string | undefined;
  let conversationId: string | undefined;
  const errors: string[] = [];
  let result: unknown;
  let events = '';
  let pendingEvents: Promise<string> | undefined;
  let stopSuite = false;

  try {
    const conversation = record(await request('/conversations', { title: `Web quality ${scenario.id}`, model }));

    conversationId = String(conversation.id);

    const run = record(await request('/runs', { conversationId, model,
      content: [{ type: 'text', text: scenario.prompt }], tools: [{ name: 'web' }],
      settings, providerStreamingEnabled: scenario.streaming ?? true }));

    runId = String(run.runId);
    pendingEvents = fixture.events(runId, controls.runTimeoutMs + 30_000).catch(error => {
      errors.push(`SSE: ${String(error)}`);

      return '';
    });

    const terminal = await waitTerminal(runId);

    events = await pendingEvents;
    result = await request(`/runs/${runId}/result`);

    assert.equal(terminal.status, 'completed', `Run failed: ${terminal.errorCode ?? terminal.status}`);
    await validateSavedSources(runId, conversationId, result, events);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    stopSuite = !await confirmStopped(runId, errors);

    if (pendingEvents) events = await pendingEvents;
  }

  const id = repetition === 1 ? scenario.id : `${scenario.id}-repeat-${repetition}`;
  const review = readReview(id);
  const modelTraceCapture = await fixture.flushModelTraces();
  const evidence = await exportEvidence(scenario, runId, result, errors, review);
  const outcome = webAcceptanceCaseOutcome(errors, stopSuite, fixture.admissionRejections().slice(admissionCursor),
    fixture.requestLimitRejections().slice(requestLimitCursor));

  // Preserve both successes and failures before the disposable database is removed.
  // Captures are private ignored acceptance artifacts, never UI activity or PR text.
  await writeFile(join(output, `${id}.json`), JSON.stringify({ scenario, repetition, model, baselineModel: scenario.baselineModel,
    settings, controls, inputLimitBytes: webAcceptanceModelInputLimit(model), requestTimeoutsMs: WEB_ACCEPTANCE_REQUEST_TIMEOUTS_MS,
    startupTimeoutMs: fixture.startupTimeoutMs, runtimeSettings: fixture.runtimeSettings, modelTraceCapture, runId, result, ...outcome,
    requestedDates: { startDate: today, endDate: followingDate }, review,
    controlledTavilyFailure: scenario.fallback === true, evidence, events,
    ...(outcome.errors.length ? { diagnostics: fixture.diagnostics() } : {}) }, null, 2));

  return { id: scenario.id, repetition, model, baselineModel: scenario.baselineModel, settings, inputLimitBytes: webAcceptanceModelInputLimit(model),
    startupTimeoutMs: fixture.startupTimeoutMs, requestTimeoutsMs: WEB_ACCEPTANCE_REQUEST_TIMEOUTS_MS,
    runId, ...outcome,
    invocations: evidence?.invocations.map(row => ({ functionName: row.functionName, status: row.status })) };
}

async function validateSavedSources(runId: string, conversationId: string, result: unknown, events: string): Promise<void> {
  const message = record(record(result).message);
  const sources = record(message.webSources);

  assert(Array.isArray(sources.entries) && sources.entries.some(entry => record(entry).citedInAnswer === true), 'No recorded source cited in answer');

  const history = await request(`/conversations/${conversationId}/messages?includeIntermediate=true`);

  assert(Array.isArray(history));
  assert.deepEqual(record(history.find(item => record(item).id === message.id)).webSources, sources);

  const recovery = record(await request(`/runs/${runId}/recovery`));

  assert.deepEqual(record(recovery.partialMessage).webSources, sources);

  validateTerminalSources(result, events);
}

function validateTerminalSources(result: unknown, events: string): void {
  const sources = record(record(record(result).message).webSources);
  const completed = events.replaceAll('\r\n', '\n').split('\n\n')
    .find(event => event.split('\n').includes('event: run.completed'));

  assert(completed, 'Missing canonical run.completed SSE event');

  const terminalData = completed.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');

  assert.deepEqual(record(record(JSON.parse(terminalData)).message).webSources, sources);
}

async function confirmStopped(runId: string | undefined, errors: string[]): Promise<boolean> {
  if (!runId) return true;

  try {
    const state = record(await request(`/runs/${runId}`));

    if (!['completed', 'failed', 'cancelled'].includes(String(state.status))) {
      await request(`/runs/${runId}/cancel`, {});
      await waitTerminal(runId);
    }

    return true;
  } catch (error) {
    errors.push(`Cannot confirm stopped Run: ${String(error)}`);

    return false;
  }
}

async function exportEvidence(scenario: Scenario, runId: string | undefined, result: unknown, errors: string[], review: QualityReview | undefined) {
  if (!runId) return undefined;

  let evidence: ReturnType<typeof readEvidence>;

  try {
    evidence = readEvidence(runId);
  } catch (error) {
    errors.push(`Evidence export: ${String(error)}`);
    await preserveDatabase(scenario.id, errors);

    return undefined;
  }

  try { validateScenarioEvidence(scenario, result, evidence, errors, { startDate: today, endDate: followingDate }, review); }
  catch (error) { errors.push(`Evidence validation: ${String(error)}`); }

  return evidence;
}

async function preserveDatabase(id: string, errors: string[]): Promise<void> {
  // Preserve owned files when structured export fails. A concurrent-copy snapshot
  // is not a backup guarantee; artifacts remain private and ignored.
  await Promise.all(['', '-wal', '-shm'].map(async suffix => {
    try {
      await copyFile(join(fixture.directory, `candidate.sqlite${suffix}`), join(output, `${id}.sqlite${suffix}`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(`Database preservation: ${String(error)}`);
    }
  }));
}

function readEvidence(runId: string) {
  const db = new DatabaseSync(join(fixture.directory, 'candidate.sqlite'), { readOnly: true });

  try {
    return {
      scope: db.prepare('SELECT id AS runId, userId, conversationId FROM runs WHERE id = ?').get(runId),
      invocations: db.prepare('SELECT id, functionName, status, displayArguments, displayResult FROM tool_invocations WHERE runId = ? ORDER BY createdAt').all(runId),
      attempts: db.prepare('SELECT a.* FROM web_retrieval_attempts a JOIN web_retrieval_operations o ON o.toolInvocationId = a.toolInvocationId WHERE o.runId = ?').all(runId),
      operations: db.prepare('SELECT toolInvocationId, runId, userId, conversationId, operation, status, requestHash, canonicalSearchRequest, result FROM web_retrieval_operations WHERE runId = ?').all(runId),
      captures: db.prepare('SELECT capture FROM web_captures WHERE runId = ?').all(runId).map(row => JSON.parse(String(row.capture)) as unknown),
      reads: readCaptureReads(db, runId),
    };
  } finally { db.close(); }
}

function readCaptureReads(db: DatabaseSync, runId: string): Record<string, unknown>[] {
  const hasResult = db.prepare('PRAGMA table_info(web_capture_reads)').all().some(column => column.name === 'result');

  return db.prepare(hasResult
    ? 'SELECT captureId, toolInvocationId, runId, result FROM web_capture_reads WHERE runId = ?'
    : 'SELECT captureId, toolInvocationId, runId, NULL AS result FROM web_capture_reads WHERE runId = ?').all(runId);
}

function readReview(id: string): QualityReview | undefined {
  const value = reviews[id];

  if (value === undefined) return undefined;

  const review = record(value);

  assert(Array.isArray(review.claims), `Review ${id} must include a claims array`);

  return review as unknown as QualityReview;
}

async function replayEvidence(path: string): Promise<void> {
  const paths = (await stat(path)).isDirectory()
    ? (await readdir(path)).filter(file => file.endsWith('.json') && file !== 'summary.json').map(file => join(path, file)) : [path];
  const reports: Record<string, unknown>[] = [];

  for (const file of paths) {
    const report = await replayEvidenceFile(file);

    if (report) reports.push(report);
  }

  assert(reports.length > 0, 'No saved scenario evidence found');

  const reportPath = process.env.GAIA_WEB_QUALITY_REPLAY_OUTPUT;

  if (reportPath) {
    assert(!paths.some(file => resolve(file) === resolve(reportPath)), 'Replay output must preserve original evidence files');
    await writeFile(reportPath, JSON.stringify(reports, null, 2));
  }

  if (reports.some(report => (report.replayErrors as unknown[]).length > 0)) process.exitCode = 1;
}

async function replayEvidenceFile(file: string): Promise<Record<string, unknown> | undefined> {
  const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;

  const saved = record(parsed);

  if (!saved.scenario || !saved.evidence) return;

  const scenario = record(saved.scenario) as unknown as Scenario;
  const repetition = Number(saved.repetition ?? 1);
  const id = repetition === 1 ? scenario.id : `${scenario.id}-repeat-${repetition}`;
  const errors: string[] = [];
  const evidence = record(saved.evidence) as unknown as QualityEvidence;
  const review = readReview(id) ?? saved.review as QualityReview | undefined;
  const admissionRejections = saved.admissionRejections ?? [];

  assert(Array.isArray(admissionRejections) && admissionRejections.every(isWebAcceptanceAdmissionRejection), 'Invalid saved admission diagnostics');

  const requestLimitRejections = saved.requestLimitRejections ?? [];

  assert(Array.isArray(requestLimitRejections) && requestLimitRejections.every(isWebAcceptanceRequestLimitRejection), 'Invalid saved request-limit diagnostics');

  validateReplayEvidence(saved, scenario, evidence, errors, review);

  const outcome = webAcceptanceCaseOutcome(errors, false, admissionRejections, requestLimitRejections);

  console.log(`${file}: ${outcome.status} ${JSON.stringify(outcome.errors)}`);

  return { file, scenario: scenario.id, repetition, originalErrors: saved.errors, review, replayErrors: outcome.errors,
    ...(outcome.qualificationFailure ? { qualificationFailure: outcome.qualificationFailure, admissionRejections } : {}),
    ...(requestLimitRejections.length ? { requestLimitRejections } : {}),
    ...(saved.inputLimitBytes !== undefined ? { inputLimitBytes: saved.inputLimitBytes } : {}) };
}

function validateReplayEvidence(saved: Record<string, unknown>, scenario: Scenario, evidence: QualityEvidence,
  errors: string[], review: QualityReview | undefined): void {
  try {
    // Older receipts omitted operation IDs. Restore only an unambiguous identity
    // via canonical returned sourceRef + the capture's creating invocation ID.
    for (const operation of evidence.operations) restoreOperationIdentity(operation, evidence);

    const dates = saved.requestedDates ? record(saved.requestedDates) : inferNewsDates(evidence);

    validateScenarioEvidence(scenario, saved.result, evidence, errors, dates as { startDate: string; endDate: string }, review);

    if (saved.result && record(saved.result).message) {
      assert(typeof saved.events === 'string', 'Saved receipt must include terminal event text');
      validateTerminalSources(saved.result, saved.events);
    }
  } catch (error) { errors.push(`Evidence replay: ${String(error)}`); }
}

function restoreOperationIdentity(operation: Record<string, unknown>, evidence: QualityEvidence): void {
  if (operation.toolInvocationId !== undefined || operation.status !== 'accepted') return;

  const result = record(JSON.parse(String(operation.result)));
  const windows = Array.isArray(result.results) ? result.results.map(record) : [result];
  const ids = new Set(evidence.captures.map(record).filter(capture => windows.some(window => window.sourceRef === capture.id)).map(capture => capture.toolInvocationId));

  if (ids.size === 1) operation.toolInvocationId = [...ids][0];
}

function inferNewsDates(evidence: QualityEvidence): Record<string, unknown> {
  const search = evidence.invocations.find(row => row.functionName === 'web_search' && row.status === 'completed');

  return search ? record(record(JSON.parse(String(search.displayArguments))).value) : {};
}

function record(value: unknown): Record<string, unknown> {
  assert(value && typeof value === 'object' && !Array.isArray(value));

  return value as Record<string, unknown>;
}

async function request(route: string, body?: unknown): Promise<unknown> {
  const response = await fixture.request(route, body);

  assert([200, 202].includes(response.status), `HTTP ${response.status} for ${route}`);

  return response.value;
}

async function waitTerminal(runId: string): Promise<Record<string, unknown>> {
  const deadline = Date.now() + controls.runTimeoutMs;

  while (Date.now() < deadline) {
    const run = record(await request(`/runs/${runId}`));

    if (['completed', 'failed', 'cancelled'].includes(String(run.status))) return run;

    await delay(250);
  }

  await request(`/runs/${runId}/cancel`, {});

  throw new Error('Quality Run timed out; cancelled without retry');
}
