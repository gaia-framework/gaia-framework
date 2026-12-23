import type { AgentTeam, TeamOperation, TeamPreset } from '../../../models/subagents/AgentTeam.js';

export type PresetMutation = { id?: string; expectedRevision?: number; preset?: Omit<TeamPreset, 'id' | 'revision'> };

export interface TeamReceipt {
  key: string;
  revision: number;
  subagentId: string;
  childRunId: string;
  attempt: number;
}

/** Only a fresh commit carries the board at its exact revision. Never part of the public receipt. */
export type TeamCommit = { result: unknown; board: AgentTeam };

export interface AgentTeamRepository {
  /** Read-only export. Never acknowledges changes or attempts settlement. */
  snapshot(userId: string, rootRunId: string): Promise<AgentTeam | undefined>;
  get(userId: string, rootRunId: string, seen?: boolean): Promise<AgentTeam | undefined>;
  renewClaims?(): Promise<void>;
  deferDispatch?(rootRunId: string, revision: number): Promise<void>;
  dueBoards?(limit: number): Promise<{ userId: string; rootRunId: string; dispatchRevision: number }[]>;
  acknowledgeDispatch?(rootRunId: string, revision: number): Promise<void>;
  sampleHealth?(): Promise<void>;
  reconcilePending(limit: number): Promise<AgentTeam[]>;
  events(userId: string, rootRunId: string, after: number, limit: number): Promise<{ items: unknown[]; nextCursor?: number }>;
  replay(operation: TeamOperation): Promise<unknown>;
  execute(operation: TeamOperation): Promise<TeamCommit | { result: unknown; board?: never }>;
  presets(userId: string): Promise<TeamPreset[]>;
  changePreset(userId: string, key: string, hash: string, mutation: PresetMutation): Promise<TeamPreset | null>;
}
