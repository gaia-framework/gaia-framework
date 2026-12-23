import type { Knex } from 'knex';
import { teamConflict, type TeamKnowledge, type TeamOperation, type TeamPreset, type AgentTeam } from '../../../../domain/models/subagents/AgentTeam.js';

type Scope = NonNullable<TeamOperation['knowledgeScope']>;

/** A projection of completed source boards, never of private message or tool history. */
export async function attachKnowledge(trx: Knex.Transaction, userId: string, board: AgentTeam, scope: Scope) {
  const { projectId, presetId } = scope;
  const current = await trx('subagent_presets').where({ userId, id: presetId }).forUpdate().first('data');
  const preset: TeamPreset | undefined = current && JSON.parse(current.data);
  if (!preset?.shareKnowledge || preset.projectId !== projectId || preset.revision !== scope.revision)
    teamConflict('Team knowledge settings changed. Start a new Run.');
  const identity = { knowledgeProject: projectId, knowledgePreset: presetId };
  const rows = await trx('subagent_boards').where({ ...identity, userId, status: 'complete' })
    .whereNotNull('knowledgeAt').orderBy('knowledgeAt', 'desc').orderBy('rootRunId').limit(8).select('data');
  const knowledge: TeamKnowledge[] = [];
  const seen = new Set<string>();
  let remaining = 10000;
  for (const row of rows) {
    const source: AgentTeam = JSON.parse(row.data);
    for (const task of source.tasks) {
      if (task.state !== 'accepted') continue;
      for (const finding of task.findings ?? []) {
        const id = task.key + ':' + finding.key;
        if (seen.has(id)) continue;
        seen.add(id);
        const item: TeamKnowledge = {
          rootRunId: source.rootRunId, taskKey: task.key, key: finding.key, text: finding.text, artifacts: [],
        };
        const size = JSON.stringify(item).length;
        if (size > remaining) continue;
        remaining -= size;
        for (const pin of finding.artifactVersions ?? []) {
          const artifact = source.artifacts?.find(a => a.key === pin.key && a.version === pin.version &&
            a.childRunId === task.attempts.at(-1)?.childRunId);
          if (!artifact) continue;
          const { key, title, version, text } = artifact;
          const copy = { key, title, version, text };
          const cost = JSON.stringify(copy).length + 1;
          if (cost > remaining) continue;
          item.artifacts.push(copy);
          remaining -= cost;
        }
        knowledge.push(item);
      }
    }
  }
  board.knowledge = knowledge;
  return identity;
}
