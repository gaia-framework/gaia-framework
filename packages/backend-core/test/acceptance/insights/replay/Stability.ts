import assert from 'node:assert/strict';
import { ranking } from './Ranking.js';

// Preserve the original two-year reproducer exactly. Independent, balanced
// permutations keep both the arrival mix and the number of wrong ratings fixed.
function balanced(days: number, seed: number) {
  const values = Array.from({ length: days }, (_, i) => i % 2 === 0);
  let state = seed >>> 0;
  for (let i = days - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = Math.floor((state / 4294967296) * (i + 1));
    [values[i], values[j]] = [values[j], values[i]];
  }
  return values;
}

function schedules(days: number) {
  const alternating = Array.from({ length: days }, (_, i) => i % 2 === 0);
  const paired = Array.from({ length: days }, (_, i) => i % 4 < 2);
  return [
    { name: 'paired-arrivals', meetingLatest: paired, wrongRating: alternating },
    ...[2635, 3455].map((seed) => ({
      name: 'alternating-errors-' + seed,
      meetingLatest: balanced(days, seed ^ 0x329),
      wrongRating: alternating,
    })),
    ...[1, 2, 3, 4, 5, 6].map((seed) => ({
      name: 'shuffled-' + seed,
      meetingLatest: balanced(days, seed ^ 0x329),
      wrongRating: balanced(days, seed ^ 0x728495),
    })),
  ];
}

export async function rankingStability(days: number) {
  assert(Number.isInteger(days) && days >= 16 && days % 2 === 0);
  const reports = [];
  for (const schedule of schedules(days)) {
    assert.equal(schedule.wrongRating.filter(Boolean).length, days / 2);
    const baseline = await ranking('silent', days, schedule);
    const rated = await ranking('contradictory', days, schedule);
    assert.equal(baseline.hits, schedule.meetingLatest.filter((later) => !later).length);
    assert.equal(rated.feedback, days);
    const drift = rated.hits - baseline.hits;
    const additionalConsecutive = rated.longestUnwanted - baseline.longestUnwanted;
    // Huge gains are also suspicious when the feedback carries no signal.
    // Limit random walks to a square-root envelope. Alternating mistakes
    // get a tighter bound because there are never long runs of false labels.
    const tolerance = schedule.name.startsWith('shuffled-') ? Math.ceil(Math.sqrt(days)) : 4;
    assert(Math.abs(drift) <= tolerance, `${schedule.name} drifted ${drift} from its paired baseline`);
    assert(
      additionalConsecutive <= 14,
      `${schedule.name} added over two consecutive weeks of unwanted alerts`,
    );
    reports.push({
      name: schedule.name,
      baseline: baseline.hits,
      preferred: rated.hits,
      drift,
      longestUnwanted: rated.longestUnwanted,
      additionalConsecutive,
    });
  }
  return {
    days,
    reports,
    worstAbsoluteDrift: Math.max(...reports.map((r) => Math.abs(r.drift))),
    worstAdditionalConsecutive: Math.max(...reports.map((r) => r.additionalConsecutive)),
  };
}
