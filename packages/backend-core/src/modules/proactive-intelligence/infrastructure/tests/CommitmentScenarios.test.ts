import { strict as assert } from 'node:assert';
import { day, personal } from '../../domain/Insight.js';
import { memoryRules, type Statement } from '../../domain/MemoryRules.js';

// Generate the source and expected timeline separately. Date calculations below
// use UTC midnight arithmetic, independent of the local-day parser.
const start = Date.UTC(2026, 0, 1, 12);
const verbs = ['submit', 'review', 'publish', 'check', 'deliver'];
const promises = ['I will', 'I’ll', 'I need to', 'I promised to', 'I plan to'];
const nouns = ['sales report', 'quarterly plan', 'application', 'forecast', 'agenda'];
const negatives = [
  'She said I will {task} tomorrow.',
  'I will {task} today or next Monday.',
  '“I will {task} tomorrow.”',
  'I will {task} tomorrow if approved.',
  'I will not {task} tomorrow.',
  'I will {task} tomorrow unless that changes.',
  'I will try to {task} tomorrow.',
  'I will {task} on 2026-02-30.',
  'I will {task} today at 12:10 UTC or at 12:15 UTC.',
  'I will {task} today at 26:10 UTC.',
  'I will {task} tomorrow, but only with permission.',
  'I will {task} next month.',
  'I will {task} on 03/04.',
  'I will {task} tomorrow or today.',
  'I will {task} today at 12:10 UTC if needed.',
  'I will {task} next Thursday.',
  'I will {task} as long as I have time tomorrow.',
  'I will {task} today at 11:30 UTC.',
  'I will {task} today at 12:10 UTC, assuming approval.',
  'We might {task} tomorrow.',
];

function scenario(index: number, quote: string, basis: Statement['basis'], lag = 0) {
  const observed = start + index * day;
  const evidence = { id: 'incident-' + index, quote, observed, basis };
  return memoryRules([evidence], personal, observed + lag, 'UTC');
}
function subject(i: number) {
  return verbs[i % verbs.length] + ' the ' + nouns[Math.floor(i / verbs.length) % nouns.length] + ' ' + i;
}

describe('Commitment detector timelines', () => {
  it('explains date-only follow-ups across midnight in the original zone without inferring a time', () => {
    const entry: Statement = {
      id: 'near-midnight',
      basis: 'saved',
      observed: Date.parse('2026-01-02T04:50:00Z'),
      originalZone: 'America/New_York',
      quote: 'I will review the proposal today.',
    };
    const read = (now: string) => memoryRules([entry], personal, Date.parse(now), 'UTC')[0];
    const before = read('2026-01-02T04:59:00Z');
    assert.equal(before.title, 'Commitment for 2026-01-01');
    assert.match(before.why, /America\/New_York.*No exact time/);
    assert.equal(before.confirmedDueAt, undefined);
    const after = read('2026-01-02T05:00:00Z');
    assert.match(after.why, /has passed in America\/New_York/);
    assert.equal(after.urgent, false);
    assert.equal(read('2026-01-05T05:00:00Z'), undefined);
  });

  it('accepts an explicit prefixed schedule without inventing an owner or moving the deadline', () => {
    for (const quote of [
      'I agreed to sign the contract on 1 January 2026 by 12:15 UTC.',
      'On 1st January 2026 at 12:15 UTC, I am required to submit the application.',
      'Today at 12:15 PM UTC, I personally will check the draft.',
      'At 12:15 PM UTC on January 1, 2026, I am booked to speak.',
      'On 2026-01-01 by 12:15 UTC, I will return the keys.',
      'I gave my word that I will call by 12:15 PM UTC today.',
      'Quick update — I commit to sending the plan today at 12:15 UTC.',
    ]) {
      const [item] = scenario(0, quote, 'saved');
      assert.equal(item?.urgent, true, quote);
      assert.equal(item.expiresAt, '2026-01-01T12:15:00.000Z', quote);
    }
    for (const quote of [
      'At 12:15 PM UTC today, Alex will call.',
      'I agreed to meet Sam on 31 February 2026 by 12:15 UTC.',
      'I agreed to meet Sam on 1 January 2026 by 12:15 UTC unless he calls first.',
      'I agreed to meet Sam on 1 January 2026 by 12:15 UTC or tomorrow.',
      'At 12:15 PM UTC today, I might call.',
      'Today by 12:15 UTC, I will call tomorrow.',
      'Update — I am not booked to speak today at 12:15 UTC.',
      'On 2026-01-01 by 12:15 UTC, I will call if requested.',
    ])
      assert.deepEqual(scenario(0, quote, 'prospective'), [], quote);
  });

  for (const basis of ['saved', 'prospective'] as const) {
    it('preserves attribution, date and urgency for 240 ' + basis + ' incidents', () => {
      for (let i = 0; i < 240; i++) {
        const tomorrow = new Date(start + (i + 1) * day).toISOString().slice(0, 10);
        const today = new Date(start + i * day).toISOString().slice(0, 10);
        const dates = ['tomorrow', 'on ' + tomorrow, 'at 12:25 UTC today', 'today at 15:00 UTC'];
        const quote =
          promises[Math.floor(i / 25) % promises.length] + ' ' + subject(i) + ' ' + dates[i % 4] + '.';
        const items = scenario(i, quote, basis);
        assert.equal(items.length, 1, quote);
        assert.equal(items[0].title, 'Commitment for ' + (i % 4 < 2 ? tomorrow : today), quote);
        assert.equal(items[0].urgent, i % 4 === 2, quote);
        assert.equal(items[0].evidence[0].excerpt, quote);
      }
    });

    it('withholds 240 ambiguous, expired or unsupported ' + basis + ' incidents', () => {
      const mistakes: string[] = [];
      for (let i = 0; i < 240; i++) {
        const quote = negatives[i % negatives.length].replace('{task}', subject(i));
        if (scenario(i, quote, basis, i % 20 === 11 ? 3 * day : 0).length) mistakes.push(quote);
      }
      assert.equal(mistakes.length, 0, mistakes.slice(0, 10).join('\n'));
    });
  }
});
describe('Local deadlines', () => {
  const zone = 'America/New_York';
  function check(text: string, observed: string, now = observed) {
    const r: Statement = {
      id: 'eastern',
      quote: text,
      observed: Date.parse(observed),
      originalZone: zone,
      basis: 'saved',
    };
    return memoryRules([r], personal, Date.parse(now), 'Pacific/Kiritimati');
  }

  it('resolves the original wall clock across a time-zone change and the short spring night', () => {
    const quote = 'I will submit the report by 3 PM tomorrow.';
    const start = '2026-03-08T04:30:00Z';
    const [item] = check(quote, start, '2026-03-08T18:45:00Z');
    assert.equal(item.expiresAt, '2026-03-08T19:00:00.000Z');
    assert.equal(item.urgent, true);
    assert.deepEqual(check(quote, start, '2026-03-08T19:01:00Z'), []);
  });

  it('keeps full dates as local days and does not infer midnight', () => {
    const [item] = check('I will ship on December 18, 2026.', '2026-12-18T04:30:00Z');
    assert.equal(item.title, 'Commitment for 2026-12-18');
    assert.equal(item.urgent, false);
    assert.deepEqual(check('I will ship on February 30, 2026.', '2026-02-28T04:30:00Z'), []);
  });

  it('withholds missing hours, repeated hours, foreign zone abbreviations and conflicting dates', () => {
    assert.deepEqual(check('I will leave at 2:30 AM today', '2026-03-08T05:00Z'), []);
    assert.deepEqual(check('I will leave at 1:30 AM today', '2026-11-01T04:30Z'), []);
    assert.deepEqual(check('I will leave at 1:30 PM PST tomorrow', '2026-11-01T04:30Z'), []);
    assert.deepEqual(check('I will leave at 1:30 PM pst tomorrow', '2026-11-01T04:30Z'), []);
    assert.deepEqual(check('I will leave at 1:30 PM Pacific tomorrow', '2026-11-01T04:30Z'), []);
    assert.deepEqual(check('I will leave tomorrow on December 18, 2026', '2026-12-16T15:00Z'), []);
  });
});
