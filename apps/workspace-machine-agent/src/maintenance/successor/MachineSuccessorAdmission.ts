import { MachineMaintenancePendingError } from '../activation/MachineMaintenancePendingError.js';
import { assertRecipientBinding, type SuccessorHistoryEntry } from './MachineSuccessorHistory.js';
import { successorUnavailable, type NativeSuccessorRecipient } from './MachineSuccessorIntent.js';
import { validateNativeRecipient } from './MachineSuccessorRecords.js';

export interface SuccessorAdmissionPorts {
  captureRecipient(): Promise<NativeSuccessorRecipient>;
  verifyAuthority(recipient: NativeSuccessorRecipient): Promise<void>;
  latest(recipient: NativeSuccessorRecipient): Promise<SuccessorHistoryEntry | undefined>;
  assertLive(entry: SuccessorHistoryEntry): Promise<void>;
  claim(recipient: NativeSuccessorRecipient): Promise<void>;
}

/** The production composition supplies kernel/host/catalog/ledger readers, never request or environment context.
 * assertAbsent remains the existing operation gate port and repeats all observations around its flock. */
export class MachineSuccessorAdmission {
  constructor(private readonly ports: SuccessorAdmissionPorts) {}

  async assertBootstrapClaimable(): Promise<void> {
    const { entry } = await this.current();
    if (!entry.ticket || entry.claim || entry.completion) successorUnavailable();
    await this.ports.assertLive(entry);
  }

  async claimBootstrap(selectionSha256: string): Promise<void> {
    await this.assertBootstrapClaimable();
    const recipient = await this.ports.captureRecipient();
    // The loader must import the exact selection it verified before this independent native observation.
    if (recipient.selectionSha256 !== selectionSha256) successorUnavailable();
    await this.ports.claim(recipient);
    await this.assertStartup();
  }

  async assertStartup(): Promise<void> {
    const { recipient, entry } = await this.current();
    assertExactClaim(recipient, entry);
    if (!entry.completion) await this.ports.assertLive(entry);
  }

  async assertAbsent(): Promise<void> {
    const { recipient, entry } = await this.current();
    if (!entry.completion) throw new MachineMaintenancePendingError();
    assertExactClaim(recipient, entry);
    // Completion retains historical issuer evidence. It does not require that exited issuer to stay alive.
  }

  private async current(): Promise<{ recipient: NativeSuccessorRecipient; entry: SuccessorHistoryEntry }> {
    const recipient = await this.ports.captureRecipient();
    validateNativeRecipient(recipient);
    await this.ports.verifyAuthority(recipient);
    const entry = await this.ports.latest(recipient);
    if (!entry) throw new MachineMaintenancePendingError();
    assertRecipientBinding(recipient, entry.intent);
    return { recipient, entry };
  }
}

function assertExactClaim(recipient: NativeSuccessorRecipient, entry: SuccessorHistoryEntry): void {
  if (!entry.claim || JSON.stringify(entry.claim.recipient) !== JSON.stringify(recipient)) successorUnavailable();
  if (entry.completion && JSON.stringify(entry.completion.recipient) !== JSON.stringify(recipient)) successorUnavailable();
}
