import { day } from '../Insight.js';
import type { Signal } from '../continuity/Continuity.js';

// Only explicit usefulness judgments enter the comparison. Timing errors,
// factual accuracy and implicit dismissal are separate diagnostic signals.
function count(signals: Signal[]) {
  const total = (reason: Signal['reason']) => signals.filter((s) => s.reason === reason).length;
  const helpful = total('outcome_useful');
  const inaccurate = total('outcome_incorrect') + total('inaccurate');
  const mistimed = total('outcome_bad_timing') + total('wrong_timing');
  const missed = total('outcome_missed');
  const dismissed = total('behavior_dismissed');
  return {
    helpful,
    inaccurate,
    mistimed,
    missed,
    dismissed,
    rated: helpful + inaccurate + mistimed + missed,
  };
}

function trend(current: ReturnType<typeof count>, previous: ReturnType<typeof count>) {
  if (current.rated < 8 || previous.rated < 8) return 'Too few reports to compare the two periods reliably.';
  // Overlapping Wilson intervals are deliberately inconclusive.
  const bounds = ({ helpful, rated }: ReturnType<typeof count>) => {
    const p = helpful / rated,
      z = 1.96;
    const center = p + (z * z) / (2 * rated),
      radius = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * rated)) / rated);
    return [(center - radius) / (1 + (z * z) / rated), (center + radius) / (1 + (z * z) / rated)];
  };
  const [low, high] = bounds(current),
    [priorLow, priorHigh] = bounds(previous);
  if (low > priorHigh) return 'A larger share of your recent reports marked an update useful.';
  if (high < priorLow) return 'A smaller share of your recent reports marked an update useful.';
  return 'Your reports show no clear change in usefulness.';
}

function advice(c: ReturnType<typeof count>) {
  if (c.missed)
    return 'Review missed updates in Why was GAIA quiet? Check important alerts and reserved slots.';
  if (c.inaccurate) return 'Check the source evidence on incorrect updates before relying on related plans.';
  if (c.mistimed) return 'Review quiet hours, calendar availability and briefing time.';
  if (c.dismissed >= 3) return 'Dismissals are separate from ratings. Consider grouping routine updates.';
  return 'Mark useful, incorrect, mistimed or missed updates to improve this comparison.';
}

export function evaluateFeedback(signals: Signal[], now: number) {
  const days = 15;
  const recent = signals.filter(
    (s) => s.at <= now && s.at > now - 2 * days * day && s.expires > now && s.ranked,
  );
  const current = count(recent.filter((s) => s.at > now - days * day));
  const previous = count(recent.filter((s) => s.at <= now - days * day));
  return {
    ...current,
    days,
    previousHelpful: previous.helpful,
    previousRated: previous.rated,
    summary: trend(current, previous),
    advice: advice(current),
  };
}
