import type { ContextScope } from '../../../models/projects/ContextScope.js';
import type {
  IdentityMode,
  IdentityWorkerStatus,
  IdentityOwner,
  JournalDetail,
  JournalImpact,
  ProfileChangePage,
  JournalEntry,
  JournalPage,
  JournalQuery,
  ReflectionProposal,
} from '../../../models/identity/AdaptiveIdentity.js';

export interface IdentityPolicy {
  mode: IdentityMode;
  revision: number;
  conversationLearning: boolean;
  historyOverride?: boolean;
}

export interface JournalEdit {
  revision: number;
  content?: string;
  pinned?: boolean;
  retired?: boolean;
}

export interface IdentityRepository {
  workerStatus(
    owner: IdentityOwner,
    hostMode: string,
    now: number,
    historyDefault: boolean,
  ): Promise<IdentityWorkerStatus>;
  policy(owner: IdentityOwner): Promise<IdentityPolicy>;
  changeMode(owner: IdentityOwner, mode: IdentityMode, revision: number): Promise<void>;
  interactiveRun(userId: string, conversationId: string, runId: string): Promise<boolean>;
  participant(userId: string, conversationId: string): Promise<IdentityOwner | undefined>;
  journal(owner: IdentityOwner, query: JournalQuery, scope?: ContextScope): Promise<JournalPage>;
  bySources(
    owner: IdentityOwner,
    scope: ContextScope,
    ids: readonly string[],
    kind?: JournalQuery['kind'],
  ): Promise<JournalEntry[]>;
  details(owner: IdentityOwner, id: string, scope?: ContextScope): Promise<JournalDetail>;
  entry(owner: IdentityOwner, id: string, scope?: ContextScope): Promise<JournalEntry>;
  share(owner: IdentityOwner, id: string, revision: number): Promise<JournalEntry>;
  profile(owner: IdentityOwner, scope: ContextScope): Promise<JournalEntry[]>;
  reserveRead(runId: string): Promise<boolean>;
  rememberClaims(
    runId: string,
    entries: readonly JournalEntry[],
    profile: boolean,
    revision: number,
  ): Promise<void>;
  claims(
    runId: string,
  ): Promise<{ entryId: string; digest: string; profile: boolean; policyRevision: number }[]>;
  changes(owner: IdentityOwner, scope: ContextScope, cursor?: string): Promise<ProfileChangePage>;
  revisions(owner: IdentityOwner, id: string): Promise<JournalEntry[]>;
  edit(owner: IdentityOwner, id: string, edit: JournalEdit): Promise<JournalEntry>;
  forget(owner: IdentityOwner, id: string, revision: number): Promise<void>;
  impact(owner: IdentityOwner, id?: string): Promise<JournalImpact>;
  reset(owner: IdentityOwner): Promise<void>;
  prioritize(owner: IdentityOwner, projectId: string | null): Promise<number>;
  propose(
    owner: IdentityOwner,
    conversationId: string,
    messageId: string,
    proposal: ReflectionProposal,
  ): Promise<boolean>;
}
