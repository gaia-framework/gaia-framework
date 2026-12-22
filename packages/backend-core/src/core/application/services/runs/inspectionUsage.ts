import type { RunInspection, RunInspectionUsage } from '../../dtos/runs/RunInspectionDto.js';
import type { InspectionRecords } from './RunInspectionReader.js';

export function requestUsage(row: InspectionRecords['reservations'][number]): RunInspectionUsage {
  const usage = row.actualUsage;

  return {
    inputTokens: usage?.inputTokens,
    outputTokens: usage?.outputTokens,
    cachedInputTokens: usage?.cachedInputTokens,
    reasoningOutputTokens: usage?.reasoningOutputTokens,
    reportedCostMicroUnits: usage?.costMicroUnits,
    estimatedCostMicroUnits: usage?.costMicroUnits == null ? row.estimatedCostMicroUnits : undefined,
  };
}

export function summarize(requests: RunInspectionUsage[]): RunInspection['usage'] {
  const totals: RunInspection['usage'] = { reservations: requests.length, missingTokenReports: 0, unpriced: 0 };

  for (const usage of requests) {
    if (usage.inputTokens == null || usage.outputTokens == null) totals.missingTokenReports++;

    if (usage.reportedCostMicroUnits == null && usage.estimatedCostMicroUnits == null) totals.unpriced++;

    for (const key of Object.keys(usage) as (keyof RunInspectionUsage)[]) {
      const value = usage[key];

      if (value != null) totals[key] = (totals[key] ?? 0) + value;
    }
  }

  return totals;
}
