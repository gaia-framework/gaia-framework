import type { MachineCapacityArm, MachineCapacityReconciliation } from '@gaia-framework/workspace-machine-protocol';

/** The first increment retains closed reconciliation only; neither variant authorizes a writer. */
export type ClosedMachineCapacityActivation = {
  phase: 'reconciled'; reconciliation: MachineCapacityReconciliation; arm?: never;
  admission: 'closed-prerequisites'; createdAt: Date;
} | {
  phase: 'armed'; reconciliation: MachineCapacityReconciliation; arm: MachineCapacityArm;
  admission: 'closed-prerequisites'; createdAt: Date;
};
