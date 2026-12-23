import { requestUsage, summarize } from './inspectionUsage.js';
import type { ConversationInspection, RunInspectionUsage } from '../../dtos/runs/RunInspectionDto.js';
import type { ConversationRecords } from './RunInspectionReader.js';

export function conversationSummary(
  conversationId: string,
  page: ConversationRecords,
): ConversationInspection {
  const rootByChild = new Map(page.children.map(row => [row.id, row.rootRunId]));
  const groups = new Map(page.roots.map(row => [row.id, {
    childRuns: 0, toolCalls: 0, requests: [] as RunInspectionUsage[],
  }]));

  for (const child of page.children) groups.get(child.rootRunId)!.childRuns++;

  let toolCalls = 0;

  for (const tool of page.tools) {
    groups.get(rootByChild.get(tool.runId) ?? tool.runId)!.toolCalls += tool.count;
    toolCalls += tool.count;
  }

  const all: RunInspectionUsage[] = [];
  const children: RunInspectionUsage[] = [];
  const byModel = new Map<string | undefined, RunInspectionUsage[]>();

  for (const request of page.requests) {
    const usage = requestUsage(request);
    const root = rootByChild.get(request.runId);
    const bucket = byModel.get(request.model) ?? [];

    bucket.push(usage);
    byModel.set(request.model, bucket);
    groups.get(root ?? request.runId)!.requests.push(usage);
    all.push(usage);

    if (root) children.push(usage);
  }

  let modelSwitches = 0;
  const turns = page.roots.map((row, index) => {
    const previous = page.roots[index + 1]?.model;
    if (previous && row.model && row.model !== previous) modelSwitches++;

    const group = groups.get(row.id)!;

    return {
      runId: row.id,
      ...(row.team && { team: row.team }),
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      completedAt: row.completedAt?.toISOString(),
      model: row.model,
      versions: row.versions,
      historyMessages: row.historyMessages,
      inputContextTokens: row.inputContextTokens,
      childRuns: group.childRuns,
      toolCalls: group.toolCalls,
      usage: summarize(group.requests),
    };
  });

  return {
    conversationId, turns, toolCalls, modelSwitches,
    childRuns: page.children.length,
    usage: summarize(all),
    childUsage: summarize(children),
    models: Array.from(byModel, ([model, requests]) => ({ model, usage: summarize(requests) })),
    partial: page.partial,
    nextBefore: page.nextBefore,
  };
}
