/** User opt-in; deployment limits and resource authority are resolved separately. */
export interface DelegationSettings {
  enabled: boolean;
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

export function isSubagentTool(name: string): boolean {
  return name === 'subagents' || name === 'subagent_progress' || name === 'subagent_report'
    || (SUBAGENT_TOOL_NAMES as readonly string[]).includes(name);
}
