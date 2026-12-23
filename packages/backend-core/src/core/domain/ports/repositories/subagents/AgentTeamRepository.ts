import type { AgentTeam, TeamOperation, TeamPreset } from '../../../models/subagents/AgentTeam.js';

export type PresetMutation = { id?: string; expectedRevision?: number; preset?: Pick<TeamPreset, 'name' | 'roles'> };

export interface TeamReceipt {
  key: string;
  revision: number;
  subagentId: string;
  childRunId: string;
  attempt: number;
}

export interface AgentTeamRepository {
  /** Read-only export. Never acknowledges changes or attempts settlement. */
  snapshot(userId: string, rootRunId: string): Promise<AgentTeam | undefined>;
  get(userId: string, rootRunId: string, seen?: boolean): Promise<AgentTeam | undefined>;
  reconcilePending(limit: number): Promise<AgentTeam[]>;
  events(userId: string, rootRunId: string, after: number, limit: number): Promise<{ items: unknown[]; nextCursor?: number }>;
  replay(operation: TeamOperation): Promise<unknown>;
  execute(operation: TeamOperation): Promise<unknown>;
  presets(userId: string): Promise<TeamPreset[]>;
  changePreset(userId: string, key: string, hash: string, mutation: PresetMutation): Promise<TeamPreset | null>;
}
