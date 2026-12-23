import type { ContentItem } from '../../../models/messages/Message.js';
import type { RunExecutionAuthority } from '../../../models/runs/RunExecutionSettings.js';
import type { RecoverableSubagentFinalization, SubagentCompletion, SubagentFinalization } from '../../../models/subagents/Subagent.js';
import type { SubagentWaitDelivery, SubagentWaitRequest, SubagentWaitSelection } from '../../../models/subagents/Subagent.js';
import type { Subagent, SubagentAdmission, SubagentConfiguration, SubagentLimits, SubagentWait } from '../../../models/subagents/Subagent.js';
import type { SubagentScheduling } from '../../../models/subagents/SubagentScheduling.js';

export interface AdmitSubagentInput {
  teamOperation?: import('../../../models/subagents/AgentTeam.js').TeamOperation;
  userId: string;
  subagentId: string;
  runId: string;
  parentRunId?: string;
  rootRunId?: string;
  configuration?: SubagentConfiguration;
  limits?: SubagentLimits;
  content: ContentItem[];
  idempotencyKey: string;
  requestHash: string;
  triggerMessageId?: string;
  now: Date;
}

export interface SubagentAdmissionResult {
  subagent: Subagent;
  admission: SubagentAdmission;
  replayed: boolean;
  teamCommit?: import('./AgentTeamRepository.js').TeamCommit;
}

export interface SubagentDispatchLease {
  subagent: Subagent;
  admission: SubagentAdmission;
  token: string;
  expiresAt: Date;
}

export interface SubagentListInput {
  userId: string;
  rootRunId?: string;
  parentRunId?: string;
  parentConversationId?: string;
  cursor?: string;
  limit: number;
}

export interface SubagentAdmissionListInput {
  userId: string;
  subagentId?: string;
  parentRunId?: string;
  cursor?: string;
  limit: number;
  unobservedOnly?: boolean;
  observedOnly?: boolean;
  pendingOnly?: boolean;
  /** Internal recovery context uses the latest bounded page; ordinary delivery remains FIFO. */
  newestFirst?: boolean;
  excludeRunIds?: readonly string[];
}

export interface SubagentModelUsage {
  /** Totals include cached input and reasoning output; subset metadata is never added twice. */
  inputTokens?: number;
  outputTokens?: number;
  costMicroUnits?: number;
  cachedInputTokens?: number;
  reasoningOutputTokens?: number;
}

export interface SubagentBudgetLimits {
  maxRequests?: number | null;
  maxAdmissions?: number | null;
  maxReservedInputTokens?: number | null;
  maxReservedOutputTokens?: number | null;
  maxReservedCostMicroUnits?: number | null;
  deadlineAt?: number | null;
}

export interface SubagentExecutionBudget {
  rootRunId: string;
  revision: number;
  legacyUsagePolicyUnknown: boolean;
  limits: SubagentBudgetLimits;
  modelRequestCount: number;
  admissionCount: number;
  /** Settled actual usage plus outstanding reservations, including pre-ledger consumption. */
  reservedInputTokens: number;
  reservedOutputTokens: number;
  reservedCostMicroUnits: number;
  unknownInputRequests: number;
  unknownCostRequests: number;
  unresolvedCostRequests: number;
  estimatedCostMicroUnits: number;
  estimatedCostRequests: number;
}

export interface ExtendSubagentBudgetInput {
  idempotencyKey: string;
  expectedRevision: number;
  limits: SubagentBudgetLimits;
  now: Date;
}

export interface InitializeSubagentBudgetInput extends SubagentBudgetLimits {
  maxConcurrent: number;
  maxTaskDurationMs?: number | null;
  now: Date;
}

export interface SubagentModelRequestBudget {
  requestModel?: string;
  maxConcurrent?: number;
  requestId?: string;
  pricing?: {
    inputMicroUnitsPerMillion: number;
    outputMicroUnitsPerMillion: number;
    tokenPricingCoversAllUsage: true;
  };
  maxRequests?: number | null;
  maxAdmissions?: number | null;
  maxTaskDurationMs?: number | null;
  deadlineAt?: number | null;
  maxReservedInputTokens?: number | null;
  maxReservedCostMicroUnits?: number | null;
  inputTokens?: number;
  costMicroUnits?: number;
  maxRunRequests?: number | null;
  teamLeadRequestReserve?: number;
  maxReservedOutputTokens?: number | null;
  outputTokens: number;
  now: Date;
}

export interface SubagentRepository {
  /** Persist captured policy even when the first physical request cannot be admitted. */
  initializeExecutionBudget(userId: string, runId: string, input: InitializeSubagentBudgetInput): Promise<void>;
  /** Read the owned root's current limits, capturing its initial policy if needed. */
  getOrInitializeExecutionBudget?(userId: string, runId: string, input: InitializeSubagentBudgetInput): Promise<SubagentExecutionBudget>;
  verifyTeamClaims?(userId: string, runId: string, count: number): Promise<void>;
  assertExecutionBudgetActive(userId: string, runId: string, now: Date): Promise<void>;
  /** Returns remaining child work, or durably seals admission before the parent may complete. */
  beginParentFinalization(userId: string, parentRunId: string, now: Date, completion?: SubagentCompletion,
    authority?: RunExecutionAuthority): Promise<SubagentFinalization>;
  recoverFinalization(userId: string, parentRunId: string): Promise<RecoverableSubagentFinalization | undefined>;
  /** Each provider attempt consumes one request and a conservative output reservation. */
  reserveModelRequest(userId: string, runId: string, budget: SubagentModelRequestBudget): Promise<string>;
  /** Missing usage fields preserve their outstanding reservation, even after cancellation. */
  settleModelRequest(userId: string, runId: string, reservationId: string, usage?: SubagentModelUsage): Promise<void>;
  getExecutionBudget(userId: string, runId: string): Promise<SubagentExecutionBudget | undefined>;
  extendExecutionBudget(userId: string, runId: string, input: ExtendSubagentBudgetInput): Promise<SubagentExecutionBudget>;
  create(subagent: Subagent, admission: AdmitSubagentInput, limits?: SubagentLimits): Promise<SubagentAdmissionResult>;
  findSpawnReplay(userId: string, parentRunId: string, key: string, hash: string): Promise<SubagentAdmissionResult | undefined>;
  findAdmissionReplay(userId: string, subagentId: string, key: string, hash: string): Promise<SubagentAdmissionResult | undefined>;
  admit(input: AdmitSubagentInput): Promise<SubagentAdmissionResult>;
  get(userId: string, subagentId: string): Promise<Subagent | undefined>;
  getByConversationId(userId: string, conversationId: string): Promise<Subagent | undefined>;
  getByRunId(userId: string, runId: string): Promise<Subagent | undefined>;
  list(input: SubagentListInput): Promise<{ items: Subagent[]; nextCursor?: string }>;
  getAdmission(userId: string, runId: string): Promise<SubagentAdmission | undefined>;
  getAdmissionByParentInvocation(userId: string, parentRunId: string, idempotencyKey: string): Promise<SubagentAdmission | undefined>;
  listAdmissionPage(input: SubagentAdmissionListInput): Promise<{ items: SubagentAdmission[]; nextCursor?: string }>;
  /** Bounded latest activity; use listAdmissionPage for complete assignment navigation. */
  listAdmissions(userId: string, subagentId: string, parentRunId?: string): Promise<SubagentAdmission[]>;
  /** Atomically selects the next eligible user and reserves shared/root capacity. */
  claimNextDispatch(token: string, now: Date, leaseMs: number, scheduling: SubagentScheduling): Promise<SubagentDispatchLease | undefined>;
  /** Cancellation recovery for stopped parents and closing workers, including interrupted closes. */
  listAdmissionsForClosedParents(limit: number): Promise<SubagentAdmission[]>;
  renewDispatch(lease: SubagentDispatchLease, now: Date, leaseMs: number): Promise<boolean>;
  prepareReadyForDispatch(lease: SubagentDispatchLease, now: Date): Promise<boolean>;
  markRunning(lease: SubagentDispatchLease, now: Date): Promise<boolean>;
  releaseDispatch(lease: SubagentDispatchLease, retryAt: Date, now: Date): Promise<boolean>;
  /** Idempotently releases the root reservation and exposes the next FIFO item. */
  settleRun(userId: string, runId: string, now: Date): Promise<Subagent | undefined>;
  reconcileTerminalAdmissions(now: Date, limit: number): Promise<number>;
  /** Wait-free: queued work settles and current child cancellation intent persists atomically. */
  close(userId: string, subagentId: string, now: Date): Promise<Subagent | undefined>;
  selectWait(request: SubagentWaitRequest, authority?: RunExecutionAuthority): Promise<SubagentWaitSelection>;
  saveWaitDelivery(request: SubagentWaitRequest, delivery: SubagentWaitDelivery, authority?: RunExecutionAuthority): Promise<SubagentWaitDelivery>;
  parkWait(wait: SubagentWait, authority?: RunExecutionAuthority): Promise<void>;
  isWaitReady(userId: string, parentRunId: string, now: Date, source?: 'execution'): Promise<boolean>;
  getWait(userId: string, parentRunId: string): Promise<SubagentWait | undefined>;
  clearWait(userId: string, parentRunId: string): Promise<void>;
  listReadyWaits(now: Date, limit: number): Promise<SubagentWait[]>;
  getObservedRunIds(userId: string, parentRunId: string): Promise<string[]>;
  markObservedRunIds(userId: string, parentRunId: string, runIds: string[]): Promise<void>;
}
