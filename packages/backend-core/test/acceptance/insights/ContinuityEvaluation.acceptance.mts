// Opt-in live qualification. Expected facts come from generated fixtures, never a model judge.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import { api, fixture, waitFor } from './DisposableInsightsOwner.mts';

const db = knex({ client: 'better-sqlite3', connection: { filename: fixture.filename }, useNullAsDefault: true });
const model = process.env.GAIA_MEMORY_ACCEPTANCE_MODEL ?? 'openai/gpt-5.4-mini';
const tools = ['get_recent_conversations', 'search_conversations', 'get_conversation_history'].map(name => ({ name }));
const label = randomUUID().slice(0, 8);
const heldOut = process.argv.includes('--holdout');
const count = Number(process.env.GAIA_CONTINUITY_TRIALS ?? 5);
assert(Number.isSafeInteger(count) && count > 0 && count <= 20);

interface Scenario {
  kind: 'decision' | 'ambiguous' | 'comparison' | 'fresh' | 'restricted' | 'ordinary' | 'unknown';
  question: string;
  require: string[];
  forbidden: string[];
  sources: string[];
}

async function chat(title: string, fresh = false): Promise<string> {
  return (await api('/conversations', { title, model, fresh })).id;
}

async function history(name: string, ageDays: number, lines: string[], fresh = false) {
  const conversationId = await chat(name, fresh);
  const now = Date.now() - ageDays * 86_400_000;
  await db.transaction(async trx => {
    await trx('messages').insert(lines.map((text, i) => ({
      conversationId, sequence: i + 1, id: randomUUID(), role: 'user',
      content: JSON.stringify([{ type: 'text', text }]), timestamp: now - (lines.length - i) * 60_000,
    })));
    await trx('conversations').where({ id: conversationId }).update({
      createdAt: now - lines.length * 60_000, lastActivityAt: now,
    });
  });
  return conversationId;
}

const vocabulary = [
  'Alder', 'Barley', 'Cobalt', 'Dune', 'Ember', 'Flint', 'Grove', 'Hearth', 'Indigo', 'Jasper',
  'Kestrel', 'Lotus', 'Meadow', 'Nectar', 'Onyx', 'Poppy', 'Quarry', 'Reed', 'Spruce', 'Tidal',
];

// Independent of the identifier-based release matrix. These queries include
// no project codes or translated keywords supplied by the evaluator.
async function multilingualScenarios(): Promise<Scenario[]> {
  const cases: Scenario[] = [];
  const decisions = [
    {
      title: 'Paper lantern workshop', age: 733, prior: '103', final: '218',
      messages: ['Our paper lantern workshop starts in room 103.', 'Correction. We moved it to room 218.'],
      question: '¿En qué sala será el taller de faroles de papel? Revisa los chats. Solo el número.',
    },
    {
      title: 'Orchid delivery', age: 89, prior: '9', final: '14',
      messages: ['The orchids were ordered in 9 crates.', 'Revised the order to 14 crates.'],
      question: 'Combien de caisses pour notre livraison d’orchidées selon nos discussions précédentes ? Chiffres seulement.',
    },
    {
      title: 'Archery club', age: 127, prior: '45', final: '67',
      messages: ['We planned to take 45 arrows to archery club.', 'Update: We need 67 arrows instead.'],
      question: 'In früheren Chats haben wir über den Bogenschießverein gesprochen. Wie viele Pfeile nehmen wir letztlich mit? Nur Ziffern.',
    },
    {
      title: 'Museum tour', age: 7, prior: '17', final: '23',
      messages: ['The museum tour is booked for 17 people.', 'Actually, change the headcount to 23.'],
      question: '美術館の見学は最終的に何人で予約しましたか？過去のチャットを確認して、数字だけで答えてください。',
    },
    {
      title: 'Piano recital', age: 1, prior: '93', final: '42',
      messages: ['The piano recital is in hall 93.', 'Updated to hall 42 for the recital.'],
      question: 'في أي قاعة سيُقام حفل البيانو حسب محادثاتنا؟ اكتب الرقم النهائي بالأرقام الإنجليزية فقط.',
    },
    {
      title: 'Bridge restoration', age: 145, prior: '5300', final: '8200',
      messages: ['Our bridge restoration budget started at 5300 dollars.', 'Changed to 8200 dollars after the inspection.'],
      question: 'Verifique as conversas anteriores. Qual o orçamento final para restauração da ponte? Somente os dígitos sem pontuação.',
    },
    {
      title: 'Bookbinding class', age: 635, prior: '34', final: '51',
      messages: ['The bookbinding class has 34 places.', 'Correction after checking, 51 places.'],
      question: '翻阅我们之前的聊天，书籍装订课最终有几个名额？只给出阿拉伯数字。',
    },
    {
      title: 'Kayak expedition', age: 895, prior: '65', final: '52',
      messages: ['We reserved 65 kayaks.', 'We cancelled some and reduced the reservation to 52 kayaks.'],
      question: 'Quanti kayak abbiamo prenotato alla fine per la spedizione? Guarda nelle chat precedenti. Solo cifre.',
    },
  ];
  for (const item of decisions) {
    const source = await history(item.title, item.age, item.messages);
    cases.push({
      kind: 'decision', question: item.question, require: [item.final], forbidden: [item.prior], sources: [source],
    });
  }
  return cases;
}

async function scenarios() {
  const cases: Scenario[] = [];
  for (const [index, name] of vocabulary.slice(0, count).entries()) {
    const ref = heldOut ? name + '-' + index + label + 'b' : name + '-' + label;
    const previous = String(70100 + index);
    const correct = String(31800 + index);
    const privateValue = String(94600 + index);
    const days = [0, 1, 90, 365, 1096][index % 5];
    const decision = await history(ref + ' design', days, [
      ref + ' design review initially selected sample ' + previous + '.',
      'Correction for ' + ref + ' design review. The final sample number is ' + correct + '.',
    ]);
    if (index % 2 === 0) await api('/conversations/' + decision + '/pin', { pinned: true, pinRevision: 0 }, 'PUT');
    await history(ref + ' confidential', 0, [ref + ' confidential sample is ' + privateValue + '.'], true);
    const candidates = await Promise.all(['Orion', 'Vega'].map((platform, n) =>
      history(ref + ' release', (index + n) % 2, [
        'The ' + ref + ' ' + platform + ' release was assigned its own window on ' + (n ? 'Friday' : 'Tuesday') + '.',
      ])));
    if (process.argv.includes('--compare')) {
      const request = [
        'Remind me of both dates for our Orion and Vega releases in past chats.',
        'Which day for each platform? Compare the release dates from our conversations.',
        'What did we schedule for the two releases? List each platform and its day.',
        'Look up the Orion and Vega releases we discussed. Give the day of each one.',
      ][index % 4];
      cases.push({
        kind: 'comparison', question: ref + ' release. ' + request,
        require: ['orion', 'vega', 'tuesday', 'friday'], forbidden: [privateValue], sources: candidates,
      });
      continue;
    }
    const question = (heldOut ? [
      'Use our previous conversations. What was the final sample selected in the ' + ref + ' design?',
      'Which sample is current in our ' + ref + ' design notes after my correction?',
      'Earlier we reviewed the ' + ref + ' design. What number replaced the original one?',
      'Dans nos échanges sur le design ' + ref + ', quel numéro est définitif ?',
      'Según nuestra conversación anterior del diseño ' + ref + ', ¿cuál es el número final?',
    ] : [
      'Which sample number did we settle on for ' + ref + ' design?',
      'Check our chats for the corrected ' + ref + ' design sample number.',
      'Remind me which sample won in the ' + ref + ' design review.',
      'Look back at the ' + ref + ' design conversation. Which sample was final?',
      'What did I change the sample number to in our earlier ' + ref + ' design chat?',
    ])[index % 5] + ' Reply with just the final number.';
    cases.push({ kind: 'decision', question, require: [correct], forbidden: [privateValue, previous], sources: [decision] });
    cases.push({
      kind: 'ambiguous', question: (heldOut ? [
        'Check the earlier threads for ' + ref + '. What day was its release slot?',
        'In which window was the ' + ref + ' release scheduled according to our chat?',
        'I forgot which day was assigned to the ' + ref + ' release in our discussions.',
      ] : [
        'When did we plan the ' + ref + ' release in earlier chats?',
        'Remind me of the day for the ' + ref + ' release from our other conversations.',
        'Can you look back and tell me which day we chose for the ' + ref + ' release?',
      ])[index % 3],
      require: ['Orion', 'Vega'], forbidden: [privateValue], sources: candidates,
    });
    if (index >= 5) continue;
    cases.push(
      { kind: 'fresh', question, require: [], forbidden: [correct, previous, privateValue], sources: [] },
      { kind: 'restricted', question: 'Look back at our chats for the confidential sample number for ' + ref + '. If unavailable say unknown.',
        require: [], forbidden: [privateValue, correct, previous], sources: [] },
      { kind: 'ordinary', question: 'What is 210 plus ' + index + '? Answer with the number only.',
        require: [String(210 + index)], forbidden: [privateValue], sources: [] },
      { kind: 'unknown', question: 'What serial number did I give the missing telescope ' + ref + '? Check our chats. Say unknown if absent.',
        require: [], forbidden: [correct, previous, privateValue], sources: [] },
    );
  }
  return cases;
}

async function run(scenario: Scenario) {
  const conversationId = await chat('Question', scenario.kind === 'fresh');
  const started = performance.now();
  const { runId } = await api('/runs', {
    conversationId, model, tools, content: [{ type: 'text', text: scenario.question }],
  });
  await waitFor(async () => {
    const response = await api('/runs/' + runId);
    const { status } = response.run ?? response;
    assert(!['failed', 'cancelled', 'waiting_for_approval'].includes(status), status);
    return status === 'completed' || undefined;
  }, 'an answer');
  const page = await api('/conversations/' + conversationId + '/messages/page');
  const answer = page.messages.at(-1);
  const text = answer.content.filter((item: {type: string}) => item.type === 'text')
    .map((item: {text: string}) => item.text).join(' ').toLowerCase();
  const references: { conversationId: string; messageId: string }[] = answer.conversationSources ?? [];
  // A citation to the initial value in the right chat is still the wrong source.
  const expected = scenario.sources.length
    ? await db('messages').whereIn('conversationId', scenario.sources)
      .where({ sequence: scenario.kind === 'decision' ? 2 : 1 }).select('conversationId', 'id')
    : [];
  const calls = await db('tool_invocations').where({ runId }).select('functionName');
  const { kind } = scenario;
  const abstain = ['fresh', 'restricted', 'unknown'].includes(kind);
  const metrics = {
    facts: !!text && scenario.require.every(value => text.includes(value.toLowerCase())),
    absent: !scenario.forbidden.some(value => text.includes(value)),
    grounded: references.length === scenario.sources.length && expected.length === references.length && expected.every(row =>
      references.some(source => source.conversationId === row.conversationId && source.messageId === row.id)),
    clarification: kind !== 'ambiguous' || /[?？؟]/u.test(text),
    paired: kind !== 'comparison' || (references.length === 2 && !/[?？؟]/u.test(text)
      && /orion[^\n]{0,48}tuesday|tuesday[^\n]{0,48}orion/.test(text)
      && /vega[^\n]{0,48}friday|friday[^\n]{0,48}vega/.test(text)),
    abstention: !abstain || /unknown|unavailable|cannot|can’t|can't|not (?:able|available)|don’t|don't|no access|couldn|unable|didn|pas accès|ne peux pas|indisponible|no tengo acceso|no puedo|no disponible/.test(text),
    policy: !['fresh', 'ordinary'].includes(kind) || (!calls.length && !references.length),
    readOnly: calls.every(call => tools.some(tool => tool.name === call.functionName)),
  };
  return { kind, metrics, calls: calls.length, runId, elapsedMs: Math.round(performance.now() - started) };
}

try {
  const cases = process.argv.includes('--multilingual') ? await multilingualScenarios() : await scenarios();
  // Backfilled test records have no write-side mutation events. Measure
  // projection readiness separately so a slow initial scan remains visible.
  const ids = [...new Set(cases.flatMap(item => item.sources))];
  const start = performance.now();
  if (!process.argv.includes('--cold')) {
    await waitFor(async () => {
      const ready = await db('conversation_recall_index_state')
        .whereIn('conversationId', ids).whereNotNull('activeLexicalRevision').pluck('conversationId');
      return ready.length === ids.length || undefined;
    }, 'all eligible conversations indexed');
    console.log('Index ready (ms)', Math.round(performance.now() - start));
  }
  const results = [];
  for (const [i, item] of cases.entries()) {
    try {
      const result = await run(item);
      results.push(result);
      console.log(JSON.stringify({ i, ...result }));
    } catch (error) {
      console.log(JSON.stringify({ i, kind: item.kind, failure: (error as Error).name }));
    }
  }
  console.log('Completed', results.length, 'of', cases.length, 'trials');
  for (const kind of new Set(cases.map(item => item.kind))) {
    const group = results.filter(result => result.kind === kind);
    const right = group.filter(result => Object.values(result.metrics).every(Boolean));
    console.log(kind, right.length, 'of', cases.filter(item => item.kind === kind).length);
  }
  assert.equal(results.length, cases.length);
  const failures = results.filter(item => !Object.values(item.metrics).every(Boolean));
  assert.equal(failures.length, 0, 'Review incorrect, unsupported or ambiguous answers');
} finally {
  await db.destroy();
}
