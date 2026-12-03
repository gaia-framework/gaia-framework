import {
  ClosedMachineCapacityChallengeSchema, MachineCapacityReconciliationSchema, assertMachineCapacityArm,
  type MachineCapacityReconciliation, ActiveCapacityChallengePages, OriginalNativeCapacityReadySchema,
  CommittedCapacityActivationSchema, OriginalNativeCapacityActiveSchema,
  ActiveCapacityReferenceSchema, type OriginalNativeCapacityReady, type OriginalNativeCapacityActive,
} from '@gaia-framework/workspace-machine-protocol';
import type { MachineCapacityActivationRepository, ActiveMachineCapacityActivationRepository } from '../../../domain/ports/repositories/machines/capacity/MachineCapacityActivationRepository.js';
import type { ExecutionMachineIdentity } from '../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../domain/models/machines/MachineConnection.js';

/** Authenticated adapters supply identity/fence; closed observations never enter execution preparation. */
export class MachineCapacityActivationService {
  constructor(private readonly repository: MachineCapacityActivationRepository, private readonly active?: ActiveMachineCapacityActivationRepository) {}

  async beginActive(machine: ExecutionMachineIdentity, connection: MachineConnectionFence) {
    if (!this.active) throw new Error('Original active SQL composition is unavailable');
    const packet = await this.active.beginActiveReconciliation(machine, connection);
    const complete = new ActiveCapacityChallengePages(packet.header);
    for (const page of packet.pages) complete.add(page);
    complete.finish(packet.header.activationId, packet.header.heldSetRevision);
    return packet;
  }

  async commitActive(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, input: OriginalNativeCapacityReady) {
    if (!this.active) throw new Error('Original active SQL composition is unavailable');
    return CommittedCapacityActivationSchema.parse(await this.active.commitActiveReconciliation(machine, connection, OriginalNativeCapacityReadySchema.parse(input)));
  }

  async publishActive(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, input: OriginalNativeCapacityActive) {
    if (!this.active) throw new Error('Original active SQL composition is unavailable');
    return ActiveCapacityReferenceSchema.parse(await this.active.publishNativeActive(machine, connection, OriginalNativeCapacityActiveSchema.parse(input)));
  }

  async begin(machine: ExecutionMachineIdentity, connection: MachineConnectionFence) {
    return ClosedMachineCapacityChallengeSchema.parse(await this.repository.beginClosedReconciliation(machine, connection));
  }

  async retain(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, input: MachineCapacityReconciliation) {
    const reconciliation = MachineCapacityReconciliationSchema.parse(input);
    const saved = await this.repository.retainClosedReconciliation(machine, connection, reconciliation);
    if (saved.phase !== 'armed') throw new Error('Closed SQL arm is unavailable');
    assertMachineCapacityArm(saved.reconciliation, saved.arm);
    assertMachineCapacityArm(reconciliation, saved.arm);
    return saved.arm;
  }
}
