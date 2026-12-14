import { strict as assert } from 'node:assert';
import { personal } from '../../../../src/modules/proactive-intelligence/domain/Insight.js';
import { memoryRules } from '../../../../src/modules/proactive-intelligence/domain/MemoryRules.js';

// Fixed, handwritten UTC oracle. Positions in missedPhrases are one-based.
// Score every phrase independently, without feedback or generated clarifications.
const commitments: readonly [string, string][] = [
  ['I will sign off the steel samples tomorrow at 10:04 AM.', '2027-01-12T10:04:00.000Z'],
  ['I’ll send the habitat survey by 13:15 today.', '2027-01-11T13:15:00.000Z'],
  ['Tomorrow at 3:45 PM I will deliver the museum badges.', '2027-01-12T15:45:00.000Z'],
  ['I have to collect the bird feeders today at 11:40 am.', '2027-01-11T11:40:00.000Z'],
  ['I will inspect the roof garden at 16:55 tomorrow.', '2027-01-12T16:55:00.000Z'],
  ['I need to open the pottery studio tomorrow at 8 a.m.', '2027-01-12T08:00:00.000Z'],
  ['I will email the gallery layout on January 12, 2027 at 2 PM.', '2027-01-12T14:00:00.000Z'],
  ['I will submit the migration report by noon tomorrow.', '2027-01-12T12:00:00.000Z'],
  ['I promised to photograph the model railway today at 5:20 PM.', '2027-01-11T17:20:00.000Z'],
  ['I will unlock the rehearsal room at 12:05 AM tomorrow.', '2027-01-12T00:05:00.000Z'],
  ['I will hand in the chess roster tomorrow at 12:05 PM.', '2027-01-12T12:05:00.000Z'],
  ['I am going to ring the archive tomorrow at half past two in the afternoon.', '2027-01-12T14:30:00.000Z'],
  ['I will print the trail signs at a quarter past four this afternoon.', '2027-01-11T16:15:00.000Z'],
  ['At 18:12 UTC today I will pack the planetarium lenses.', '2027-01-11T18:12:00.000Z'],
  ['I will close the pottery kiln on 2027-01-12 at 06:30 UTC.', '2027-01-12T06:30:00.000Z'],
  ['I must upload the canoe route tomorrow by 7:25 pm.', '2027-01-12T19:25:00.000Z'],
];

const decoys = [
  'I will collect the loan forms tomorrow at 2 PM if they are ready.',
  'Provided the weather holds, I will photograph the lighthouse tomorrow at 10 AM.',
  'I will pick up the soil samples at 5 PM today unless the lab closes.',
  'I will not book the ferries tomorrow at 10 AM.',
  'I won’t issue the parking permits today at 4 PM.',
  'I no longer need to reserve the recital hall tomorrow at 1 PM.',
  'Someone wrote “I will repair the lantern today at 3 PM” in the notebook.',
  'The audition script reads: "I will leave tomorrow at 9 AM."',
  'My sister said she will print the atlas at 6 PM today.',
  'I might restock the seed trays tomorrow at 2:30 PM.',
  'Maybe I will prepare the lecture today at 3 PM.',
  'I am considering whether I will mail a poster tomorrow at 11 AM.',
  'Should I check the meter at 8 PM today?',
  'Can you remind Sam that he has a dentist visit at noon tomorrow?',
  'I will collect the loaner today at 2 PM or tomorrow at 3 PM.',
  'I will send the roster at 13:85 tomorrow.',
];

function detect(quote: string) {
  const observed = Date.parse('2027-01-11T09:00:00Z');
  return memoryRules(
    [{ id: 'held-out', quote, basis: 'prospective', observed }],
    personal,
    observed,
    'UTC',
  ).filter((candidate) => candidate.kind === 'commitment');
}

export function runHoldout() {
  const missedPhrases: number[] = [];
  const wrongTimes: number[] = [];
  for (const [index, [text, expected]] of commitments.entries()) {
    const items = detect(text);
    if (items.some((item) => item.confirmedDueAt && item.confirmedDueAt !== expected))
      wrongTimes.push(index + 1);
    if (items.length !== 1 || items[0].confirmedDueAt !== expected) missedPhrases.push(index + 1);
  }
  const falseAlerts = decoys.filter((text) => detect(text).length > 0).length;
  assert.deepEqual(wrongTimes, [], 'Confidently assigned a different time to a held-out commitment');
  assert.equal(falseAlerts, 0, 'A held-out decoy triggered a commitment alert');
  return {
    positive: commitments.length,
    exact: commitments.length - missedPhrases.length,
    withheld: decoys.length - falseAlerts,
    falseAlerts,
    missedPhrases,
  };
}
