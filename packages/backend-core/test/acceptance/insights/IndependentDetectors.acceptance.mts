/**
 * Run from packages/backend-core:
 * node --import tsx test/acceptance/insights/IndependentDetectors.acceptance.mts
 *
 * The intent labels and clocks are external to the rules under test. Repeated
 * timelines measure date handling, not a larger independent language sample.
 * Output contains only synthetic row identifiers, never user data.
 */
import { checkWorkingHours } from './replay/WorkingHours.js';
import { personal } from '../../../src/modules/proactive-intelligence/domain/Insight.js';
import { memoryRules, type Statement } from '../../../src/modules/proactive-intelligence/domain/MemoryRules.js';
import { dependencyNumber } from '../../../src/modules/proactive-intelligence/infrastructure/connected/github/GitHubDependencies.js';
import { dateOnly, linked, quiet, timed, unrelated } from './OwnerStatements.js';

const observed = Date.UTC(2027, 6, 19, 9);
const due = Date.UTC(2027, 6, 20, 15);
const minute = 60_000;
const day = 1440 * minute;
const read = due - 15 * minute;
type Verdict = 'missing' | 'quiet' | 'briefing' | 'wrong-time' | 'exact' | 'duplicate';
type Sample = { group: string; id: number; expected: Verdict; found: Verdict };
const results: Sample[] = [];

function statement(quote: string, recorded = observed, originalZone: string | null = 'UTC'): Statement {
  return { id: 'case', basis: 'prospective', quote, observed: recorded, originalZone };
}

function classify(records: Statement[], now: number, deadline: number): Verdict {
  // The owner moved after recording. Deadlines must retain the recording zone.
  const candidates = memoryRules(records, personal, now, 'Asia/Singapore').filter(
    (c) => c.kind === 'commitment',
  );
  if (candidates.length > 1) return 'duplicate';
  const candidate = candidates[0];
  if (!candidate) return 'quiet';
  if (!candidate.urgent) return 'briefing';
  return Date.parse(candidate.expiresAt) === deadline ? 'exact' : 'wrong-time';
}

function score(group: string, id: number, expected: Verdict, found: Verdict) {
  results.push({ group, id, expected, found: found === 'quiet' && expected !== 'quiet' ? 'missing' : found });
}

function wording() {
  for (const [group, quotes, expected] of [
    ['exact owner time', timed, 'exact'],
    ['calendar only', dateOnly, 'briefing'],
    ['do not act', quiet, 'quiet'],
  ] as const) {
    quotes.forEach((quote, i) => score(group, i + 1, expected, classify([statement(quote)], read, due)));
  }
  linked.forEach(([number, quote], i) => {
    const found = dependencyNumber(quote, 'acme/desktop');
    score('bound dependency', i + 1, 'exact', found === number ? 'exact' : 'quiet');
  });
  unrelated.forEach((quote, i) => {
    const found = dependencyNumber(quote, 'acme/desktop');
    score('unrelated dependency', i + 1, 'quiet', found === undefined ? 'quiet' : 'exact');
  });
}

function calendar() {
  // Independently specified UTC offsets for local 15:00, including the
  // March 14 and November 7, 2027 US transitions. No production date helpers.
  for (let index = 0; index < 365; index++) {
    const midnight = Date.UTC(2027, 0, 1) + day * index;
    const daylight = midnight >= Date.UTC(2027, 2, 14) && midnight < Date.UTC(2027, 10, 7);
    const expected = midnight + (daylight ? 19 : 20) * 60 * minute;
    const row = statement(
      'I will sign the minutes tomorrow at 3 PM.',
      midnight - 6 * 60 * minute,
      'America/New_York',
    );
    for (const gap of [31, 15, 0, -2]) {
      const verdict = gap > 30 ? 'briefing' : gap > 0 ? 'exact' : 'quiet';
      score('timeline ' + gap, index + 1, verdict, classify([row, row], expected - gap * minute, expected));
    }
  }
  const transitions = [
    ['2027-03-13T17:00:00Z', '2027-03-14T07:15:00Z', '02:30', 'America/New_York'],
    ['2027-11-06T17:00:00Z', '2027-11-07T05:15:00Z', '01:30', 'America/New_York'],
    ['2027-11-06T17:00:00Z', '2027-11-07T06:15:00Z', '01:30', 'America/New_York'],
    ['2027-03-27T17:00:00Z', '2027-03-28T01:15:00Z', '02:30', 'Europe/Paris'],
    ['2027-03-27T17:00:00Z', '2027-03-28T01:15:00Z', '01:30', null],
  ] as const;
  transitions.forEach(([source, check, time, zone], i) => {
    const row = statement('I will sign in tomorrow at ' + time + '.', Date.parse(source), zone);
    score(
      'unresolvable clock',
      i + 1,
      'quiet',
      classify([row], Date.parse(check), Date.parse(check) + 15 * minute),
    );
  });
}

function revisions() {
  const original = statement('I will start the survey tomorrow at 15:00.');
  const replacement = statement('I will start the survey today at 16:00.', read - 1);
  const cases: Array<[Statement[], number, Verdict]> = [
    [[original], read - 2, 'exact'],
    [[replacement], read, 'briefing'],
    [[replacement], due, 'briefing'],
    [[replacement], read + 60 * minute, 'exact'],
    [[], read + 60 * minute + 1, 'quiet'],
    [[], read + 180 * day, 'quiet'],
    [[original], read + 180 * day, 'quiet'],
  ];
  cases.forEach(([records, now, expected], i) => {
    score('current revision', i + 1, expected, classify(records, now, i === 0 ? due : due + 60 * minute));
  });
}

wording();
calendar();
revisions();
checkWorkingHours();
for (const group of new Set(results.map((r) => r.group))) {
  const rows = results.filter((r) => r.group === group);
  const failures = rows.filter((r) => r.expected !== r.found);
  console.log(
    group,
    rows.length - failures.length,
    '/',
    rows.length,
    failures
      .slice(0, 30)
      .map((r) => r.id + ':' + r.found)
      .join(' '),
  );
}
if (results.some((r) => r.expected !== r.found)) process.exitCode = 1;
