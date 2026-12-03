import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { parseMachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { verifyReleaseTree } from '../../release/verifyMachineAgentRelease.js';
import { LinuxMachineService, LinuxMachineServiceCommands } from '../systemd/LinuxMachineService.js';
import { LinuxMachineUnitQuarantine } from '../quarantine/LinuxMachineUnitQuarantine.js';
import { MachineMaintenanceLocks } from '../activation/MachineMaintenanceLocks.js';
import { assertNativeRecipientProcess } from './MachineNativeRecipient.js';
import { machineServiceInstance } from '../systemd/MachineServiceInstance.js';
import { MachineSuccessorAuthorizer } from './MachineSuccessorAuthorizer.js';
import { MachineSuccessorAuthority } from './MachineSuccessorAuthority.js';
import { MachineSuccessorFiles } from './MachineSuccessorFiles.js';
import { MachineSuccessorPayload } from './MachineSuccessorPayload.js';
import { successorUnavailable, type NativeSuccessorRecipient, type SuccessorHandoffIntent,
  type SuccessorHandoffRequest, type SuccessorPreparationIntent, type SuccessorPreparationReceipt,
  type SuccessorPreparationRequest } from './MachineSuccessorIntent.js';
import type { SuccessorPlatform } from './MachineSuccessorCoordinator.js';

/** Fixed native lifecycle. No old installation is stopped/adopted, and no shell or caller path is accepted. */
export class LinuxMachineSuccessorPlatform implements SuccessorPlatform {
  private readonly locks = new MachineMaintenanceLocks();
  private readonly issuer = new MachineSuccessorAuthorizer();
  private readonly ledger = new MachineSuccessorFiles();
  private readonly commands = new LinuxMachineServiceCommands();
  private readonly preparing = new Set<string>();

  constructor(private readonly payload = new MachineSuccessorPayload(verifyReleaseTree),
    private readonly authority = new MachineSuccessorAuthority(verifyReleaseTree),
    private readonly service: (installationId: string) => Promise<LinuxMachineService> = recipientService) {}

  acquireCoordinator() { return this.locks.acquireCoordinator(); }

  closeAdmission() { return this.locks.closeAdmission(); }

  acquireOfflineLocks() { return this.locks.acquireOfflineLocks(); }

  captureIssuer(request: SuccessorPreparationRequest | SuccessorHandoffRequest) { return this.issuer.capture(request); }

  assertIssuer(...args: Parameters<MachineSuccessorAuthorizer['assertLive']>) { return this.issuer.assertLive(...args); }

  async observePreparation(request: SuccessorPreparationRequest, preparedIntent?: SuccessorPreparationIntent) {
    await this.payload.verifyCandidate(request);
    return this.authority.observePreparation(request, preparedIntent);
  }

  async provision(intent: SuccessorPreparationIntent): Promise<SuccessorPreparationReceipt> {
    const receipt = await this.payload.provision(intent);
    this.preparing.add(intent.successorId);
    await this.commands.systemctl(['--no-ask-password', 'daemon-reload']);
    return receipt;
  }

  async verifyPrepared(preparation: SuccessorPreparationIntent, prepared: SuccessorPreparationReceipt,
    phase: 'offline' | 'running', expectedStateSha256?: string): Promise<void> {
    await this.payload.verifyPrepared(preparation, prepared);
    const authorityPhase = this.preparing.has(preparation.successorId) ? 'staging' : phase;
    await this.authority.verifyPrepared(preparation, prepared, authorityPhase, expectedStateSha256);
    if (phase === 'offline') await new LinuxMachineUnitQuarantine(preparation.successorId).before();
    if (authorityPhase === 'staging') this.preparing.delete(preparation.successorId);
  }

  async assertHandoffSource(intent: SuccessorHandoffIntent): Promise<string> {
    await this.payload.verifyPrepared(intent.preparation, intent.prepared);
    return this.authority.assertHandoffSource(intent);
  }

  async stopAndConfirm(intent: SuccessorHandoffIntent): Promise<void> {
    if (intent.request.action !== 'restart') successorUnavailable();
    const service = await this.service(intent.request.successorId);
    const state = await this.authority.assertRestartSource(intent);
    await this.issuer.assertLive(intent.issuer, intent.request);
    if (state === 'active') await service.stopAndConfirm();
    await new LinuxMachineUnitQuarantine(intent.request.successorId).before();
  }

  async startAndConfirm(intent: SuccessorHandoffIntent): Promise<NativeSuccessorRecipient> {
    await this.verifyPrepared(intent.preparation, intent.prepared, 'offline', intent.retainedStateSha256);
    await this.issuer.assertLive(intent.issuer, intent.request);
    const service = await this.service(intent.request.successorId);
    let recipient: NativeSuccessorRecipient | undefined;
    await service.startAndConfirm(intent.prepared.selectionSha256, async startup => {
      const latest = (await this.ledger.history(intent.preparation, intent.prepared)).at(-1);
      if (!latest?.claim) return false;
      if (latest.intent.operationId !== intent.operationId) successorUnavailable();
      const candidate = latest.claim.recipient;
      if (candidate.pid !== startup.pid || candidate.invocationId !== startup.invocationId
        || candidate.selectionSha256 !== startup.selectionSha256) successorUnavailable();
      await assertNativeRecipientProcess(candidate, service);
      await this.ledger.assertClaim(intent, candidate);
      recipient = candidate;
      return true;
    });
    if (!recipient) successorUnavailable();

    return recipient;
  }

  async assertAuthenticated(intent: SuccessorHandoffIntent, recipient: NativeSuccessorRecipient): Promise<void> {
    const service = await this.service(intent.request.successorId);
    await this.ledger.assertClaim(intent, recipient);
    await service.assertAuthenticated({ selectionSha256: recipient.selectionSha256, invocationId: recipient.invocationId, pid: recipient.pid });
    await assertNativeRecipientProcess(recipient, service);
    await this.ledger.assertClaim(intent, recipient);
  }
}

async function recipientService(installationId: string): Promise<LinuxMachineService> {
  const configuration = await new OperatorConfigurationFiles(machineServiceInstance(installationId).input).configuration();
  return new LinuxMachineService(installationId, parseMachineAgentConfig(configuration).disk.mountpoint);
}
