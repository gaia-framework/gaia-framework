import type { VoiceDelegationRecord, VoiceIdentity } from '../../../models/voice/VoiceSession.js';
import type { ToolReference } from '../../../models/tools/ToolReference.js';

export interface VoiceTaskDispatchLease {
  token: string;
  identity: VoiceIdentity;
  delegation: VoiceDelegationRecord;
  attempts: number;
  tools?: ToolReference[];
}

/** Durable admission outbox. A lease does not authorize replaying an external operation. */
export interface VoiceTaskDispatchRepository {
  claim(
    identity: VoiceIdentity,
    delegationId: string,
    token: string,
    now: number
  ): Promise<VoiceTaskDispatchLease | undefined>;
  withdrawChangedCaption(lease: VoiceTaskDispatchLease): Promise<VoiceDelegationRecord | undefined>;
  renew(lease: VoiceTaskDispatchLease, now: number): Promise<boolean>;
  complete(
    lease: VoiceTaskDispatchLease,
    status: 'dispatched' | 'completed' | 'failed'
  ): Promise<VoiceDelegationRecord | undefined>;
  fail(lease: VoiceTaskDispatchLease, code: string, retryAt: number, terminal: boolean): Promise<void>;
}
