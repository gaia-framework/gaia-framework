import { strict as assert } from 'node:assert';
import { personal, day } from '../../domain/Insight.js';
import { memoryRules, type Statement } from '../../domain/MemoryRules.js';
import { targetDay } from '../../domain/Timing.js';

describe('Personal schedules', () => {
  const observed = Date.parse('2027-02-07T03:20:00Z');
  for (const basis of ['saved', 'prospective'] as const) {
    function check(quote: string, originalZone: string | null = 'America/Chicago', now = observed) {
      const statement: Statement = { id: 'booking', quote, basis, originalZone, observed };
      return memoryRules([statement], personal, now, 'Asia/Seoul');
    }
    it('uses only the original local date for ' + basis + ' bookings', () => {
      for (const quote of [
        'My flight departs at 9:32 PM tonight.',
        'I have an evening class today at 21:32.',
        'My painting lesson is booked for 21:32 today.',
        'My checkup is scheduled for today at 21:32.',
        'I booked a session for myself today at 21:32.',
        'I’ve got a table reserved for myself at 9:32 pm tonight.',
        'My check-in with Prof. Lee is scheduled for today at 21:32.',
        'I promised Alex I’d pay by 9:32 pm today.',
      ]) {
        const [item] = check(quote);
        assert.equal(item?.expiresAt, '2027-02-07T03:32:00.000Z', quote);
        assert.equal(item.urgent, true);
        assert.equal(item.evidence[0].excerpt, quote);
        assert.deepEqual(check(quote, null), []);
        assert.deepEqual(check(quote, undefined, observed + 12 * 60_000), []);
      }
    });
    it('keeps ' + basis + ' obligations without an exact hour out of interrupts', () => {
      for (const quote of [
        'My rent payment is due tonight.',
        'I am on duty this evening.',
        'I booked myself a seat in the drawing class tonight.',
        'My fitting is booked for today.',
        'I have a consultation later this evening.',
      ]) {
        const [item] = check(quote);
        assert.equal(item?.title, 'Commitment for 2027-02-06', quote);
        assert.equal(item.urgent, false);
        assert.deepEqual(check(quote, null), [], quote);
      }
    });
    it('abstains on ambiguous, superseded and unrelated ' + basis + ' schedules', () => {
      for (const quote of [
        'I have a meeting invitation today at 21:32.',
        'I reserved a seat for my daughter tonight at 21:32.',
        'The checkup I booked for myself today is cancelled.',
        'My lesson is booked for my sister today at 21:32.',
        'I have an appointment for my daughter at 21:32 today.',
        'My son is due at 21:32 today.',
        'My daughter has a ballet lesson today at 21:32.',
        'My flight leaves today at 21:32 UTC+6.',
        'My flight leaves today at 21:32:45.',
        'My flight leaves this morning at 9:32 PM.',
        'My flight leaves today at 21:32. They changed it.',
        'My interview is in doubt at 21:32 tonight.',
        'I have a training session today at 21:32 or 22:00.',
        'My assignment is due today at 21:32, unless I get an extension.',
        'I am scheduled for tomorrow this evening at 21:32.',
        'I have a video call with Chris.',
      ]) {
        assert.deepEqual(check(quote), [], quote);
        assert.deepEqual(check(quote, undefined, observed + 3 * day), [], quote);
      }
    });
  }
});

describe('Explicit appointment times', () => {
  const observed = Date.parse('2028-02-29T20:15:00Z');
  function evaluate(quote: string, now = observed) {
    const originalZone = 'America/New_York';
    const record: Statement = {
      id: 'test',
      basis: 'prospective',
      quote,
      observed: observed - 60_000,
      originalZone,
    };
    return memoryRules([record], personal, now, 'Pacific/Auckland');
  }

  it('resolves unambiguous month first dates and validates the actual calendar', () => {
    for (const [token, expected] of [
      ['02/29/2028', '2028-02-29'],
      ['11/11/2026', '2026-11-11'],
      ['12/31/2026', '2026-12-31'],
      ['02/29/2027', undefined],
      ['04/31/2027', undefined],
      ['01/02/2026', undefined],
      ['13/01/2026', undefined],
      ['00/25/2026', undefined],
      ['10/10/26', undefined],
    ]) {
      assert.equal(targetDay('on ' + token, observed, 'UTC'), expected, token);
    }
  });

  it('preserves the speaker, evidence and original zone through common schedule wording', () => {
    for (const quote of [
      'I promise that I will send the receipt on 02/29/2028 at 15:45.',
      'I promise I’ll pick her up at 3:45 PM on 02/29/2028.',
      'Okay, I will bring my notes by 3:45 PM today.',
      'As agreed, I’ll meet them today at 15:45.',
      'As promised, I will phone the office at 3:45 this afternoon.',
      'My interview is set today at 3:45 PM.',
      'My driving test is booked on 02/29/2028 at 15:45.',
      'My eye exam is scheduled today at 3:45 PM.',
      'My lesson’s at 3:45 pm today.',
      'I am seeing the specialist at 15:45 today.',
      'My 3:45 PM consultation today is with Dr. Reyes.',
      'My 15:45 music lesson today.',
    ]) {
      const [item] = evaluate(quote);
      assert.equal(item?.expiresAt, '2028-02-29T20:45:00.000Z', quote);
      assert.equal(item.urgent, true, quote);
      assert.equal(item.evidence[0].excerpt, quote);
      assert.equal(evaluate(quote, observed - 1)[0]?.urgent, false, quote);
      assert.deepEqual(evaluate(quote, observed + 30 * 60_000), [], quote);
    }
    const [utc] = evaluate('I’ll call you on 02/29/2028 at 20:45 UTC.');
    assert.equal(utc?.expiresAt, '2028-02-29T20:45:00.000Z');
    const [later] = evaluate('I’ll arrive at 8:15 tonight.');
    assert.equal(later?.expiresAt, '2028-03-01T01:15:00.000Z');
    assert.equal(later.urgent, false);
  });

  it('never merges clocks, dates, speculative plans or someone else’s appointments', () => {
    for (const quote of [
      'As agreed, I’ll send it at 3:45 PM.',
      'My appointment’s at 15:45.',
      'I promise I will call if I can at 15:45 today.',
      'Okay, maybe I will send it today at 15:45.',
      'As promised, I will try to call today at 15:45.',
      'My brother’s consultation today is at 15:45.',
      'My appointment’s for a friend today at 15:45.',
      'My 3:45 PM consultation today is postponed.',
      'My 3:45 PM appointment reminder today is with the front desk.',
      'My meeting is booked for my colleague today at 15:45.',
      'My appointment is booked today for my daughter at 15:45.',
      'I’m seeing my dentist’s receptionist today at 15:45.',
      'I am seeing my calendar today at 15:45.',
      'I’ll meet them at 3:45 AM this afternoon.',
      'I’ll be there at 03:45 this afternoon.',
      'I’ll be there at 3:45 PM tonight.',
      'I’ll be there at 08:45 tonight.',
      'I’ll be there at 22:00 this afternoon.',
      'I will call at 15:02/29/2028.',
      'I will call on 02/29/2028:15 at 15:45.',
      'I will call on 02/29/2028/2029 at 15:45.',
      'I will call today on 02/29/2028 at 15:45.',
      'I will call today at 15:45 on 02/03/2028.',
      'I will call today at 15:45 on 02/03.',
      'I will call on 2028-02-29 and 02/29/2028 at 15:45.',
      'I will call on 02/29/2028 at 15:40 and 15:45.',
    ]) {
      assert.deepEqual(evaluate(quote), [], quote);
    }
  });
});
