/** User opt-in; deployment limits and resource authority are resolved separately. */
export interface DelegationSettings {
  enabled: boolean;
  mode?: 'standard' | 'team';
  teamId?: string;
}

export const SUBAGENT_TOOL_NAMES = [
  'subagent_list',
  'subagent_update',
  'subagent_spawn',
  'subagent_message',
  'subagent_wait',
  'subagent_inspect',
  'subagent_stop',
  'subagent_close',
] as const;

export const TEAM_LEAD_TOOLS = ['team_plan', 'team_edit', 'team_read', 'team_assign', 'team_decide'];
export const TEAM_PEER_TOOLS = ['team_send', 'team_inbox', 'team_ack'];
export const TEAM_WORKSPACE_TOOLS = ['team_artifact_publish', 'team_artifact_list', 'team_artifact_read', 'team_artifact_update', 'team_artifact_compare'];

export function coordinationTools(team: boolean): readonly string[] {
  if (!team) return SUBAGENT_TOOL_NAMES;

  return [
    ...SUBAGENT_TOOL_NAMES.filter(name => name !== 'subagent_spawn' && name !== 'subagent_message'),
    ...TEAM_LEAD_TOOLS,
  ];
}

export function isSubagentTool(name: string): boolean {
  return name === 'agent_teams' || TEAM_LEAD_TOOLS.includes(name) || TEAM_PEER_TOOLS.includes(name) || TEAM_WORKSPACE_TOOLS.includes(name)
    || name === 'subagents' || name === 'subagent_progress' || name === 'subagent_report'
    || (SUBAGENT_TOOL_NAMES as readonly string[]).includes(name);
}
