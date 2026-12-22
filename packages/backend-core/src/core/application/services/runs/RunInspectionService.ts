import { inject, injectable } from 'inversify';
import CoreTypes from '../../../infrastructure/di/types.js';
import type { RunInspection, RunInspectionEvent, RunInspectionUsage } from '../../dtos/runs/RunInspectionDto.js';
import type { InspectionRecords, RunInspectionReader } from './RunInspectionReader.js';

function requestUsage(row: InspectionRecords['reservations'][number]): RunInspectionUsage {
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

function summarize(requests: RunInspectionUsage[]): RunInspection['usage'] {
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

function orderedTimeline(records: InspectionRecords, requests: RunInspectionUsage[]) {
  const { run, events, tools, approvals, children, reservations } = records;
  const timeline: RunInspectionEvent[] = [{ kind: 'state', state: 'created', at: run.createdAt.toISOString() }];

  for (const event of events) {
    if (event.type === 'run.created' || event.type === 'run.failed') continue;

    timeline.push({ kind: 'state', state: event.type.slice('run.'.length), at: event.createdAt.toISOString() });
  }

  for (const [index, row] of reservations.entries()) {
    timeline.push({
      kind: 'reservation', at: row.createdAt.toISOString(),
      usage: requests[index], reservedCostMicroUnits: row.reservedCostMicroUnits,
    });
  }

  for (const tool of tools) {
    timeline.push({ kind: 'tool', name: tool.functionName, at: tool.createdAt.toISOString(), status: tool.status });
  }

  for (const approval of approvals) {
    timeline.push({
      kind: 'approval', status: approval.status, at: approval.createdAt.toISOString(),
      decidedAt: approval.decidedAt?.toISOString(),
    });
  }

  for (const child of children) {
    timeline.push({
      kind: 'subagent', status: child.status, runId: child.id,
      at: child.createdAt.toISOString(), completedAt: child.completedAt?.toISOString(),
    });
  }

  if (run.completedAt) timeline.push({ kind: 'state', state: run.status, at: run.completedAt.toISOString() });

  return timeline.sort((a, b) => a.at.localeCompare(b.at));
}

@injectable()
export class RunInspectionService {
  constructor(@inject(CoreTypes.RunInspectionReader) private readonly reader: RunInspectionReader) {}

  async saveFeedback(userId: string, runId: string, feedback: NonNullable<RunInspection['feedback']>) {
    return this.reader.saveFeedback?.(userId, runId, feedback) ?? false;
  }

  async inspect(userId: string, runId: string): Promise<RunInspection | null> {
    const records = await this.reader.read(userId, runId);

    if (!records) return null;

    const { run, snapshot, continuation } = records;
    const requests = records.reservations.map(requestUsage);
    const gaps: RunInspection['gaps'] = [];

    if (!snapshot) gaps.push('snapshot_unavailable');
    if (!records.hasRetainedEvents) gaps.push('events_unavailable');
    if (records.truncated) gaps.push('records_limited');

    const nodes = (records.descendants ?? []).map(child => ({
      runId: child.id, parentRunId: child.parentRunId, status: child.status, model: child.model,
      createdAt: child.createdAt.toISOString(), completedAt: child.completedAt?.toISOString(),
      usage: summarize(child.reservations.map(requestUsage)),
    }));
    const treeUsage = summarize([...requests, ...(records.descendants ?? []).flatMap(n => n.reservations.map(requestUsage))]);
    const current = {
      runId: run.id, model: snapshot?.model, status: run.status, createdAt: run.createdAt.toISOString(),
      completedAt: run.completedAt?.toISOString(), usage: summarize(requests),
    };
    const diagnostics = records.diagnostics;
    if (diagnostics) {
      for (const approval of records.approvals) {
        const duration = approval.decidedAt && approval.decidedAt.getTime() - approval.createdAt.getTime();
        diagnostics.operations.push({
          kind: 'approval', at: approval.createdAt.toISOString(), status: approval.status,
          durationMs: duration != null && duration >= 0 ? duration : undefined,
        });
      }
      diagnostics.operations.sort((a, b) => a.at.localeCompare(b.at));
    }

    return {
      diagnostics, feedback: records.feedback,
      tree: { nodes: [current, ...nodes], usage: treeUsage, partial: !!records.partialTree || records.truncated },
      runId: run.id,
      status: run.status,
      statusDetail: run.statusDetail,
      origin: run.origin,
      createdAt: run.createdAt.toISOString(),
      completedAt: run.completedAt?.toISOString(),
      model: snapshot?.model,
      admissionTraceId: snapshot?.admissionTraceId,
      context: {
        historyMessages: snapshot?.historyMessages,
        availableTools: snapshot?.availableTools,
        memoryClaims: snapshot?.memoryClaims,
        scope: snapshot?.scope,
        compactions: continuation?.compactions,
        contextCountingSkips: continuation?.contextCountingSkips,
      },
      usage: summarize(requests),
      timeline: orderedTimeline(records, requests),
      gaps,
    };
  }
}
