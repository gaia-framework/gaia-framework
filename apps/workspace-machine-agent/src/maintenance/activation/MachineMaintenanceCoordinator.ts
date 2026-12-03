import { createMaintenanceIntent, checksum, type MachineMaintenanceIntent, type MachineMaintenanceRequest } from './MachineMaintenanceIntent.js';

export interface MaintenanceLease { release(): Promise<void> }
export interface MaintenanceStartup { selectionSha256: string; invocationId: string; pid: number }
export interface MaintenanceLedger {
  assertAbsent(): Promise<void>;
  prepare(intent: MachineMaintenanceIntent): Promise<void>;
  authorizeStart(intent: MachineMaintenanceIntent, selectionSha256: string): Promise<void>;
  complete(intent: MachineMaintenanceIntent, selectionSha256: string, invocationId: string, pid: number): Promise<void>;
}

/** A Linux adapter must independently verify fixed unit ownership, compatible verified bundles,
 * exact selection CAS, retained workspace state and actual Docker writers. Locks are not that proof. */
export interface MachineMaintenancePlatform {
  acquireCoordinator(): Promise<MaintenanceLease>;
  closeAdmission(): Promise<MaintenanceLease>;
  verify(intent: MachineMaintenanceIntent): Promise<void>;
  assertIdle(intent: MachineMaintenanceIntent): Promise<void>;
  stopAndConfirm(intent: MachineMaintenanceIntent): Promise<void>;
  acquireOfflineLocks(): Promise<MaintenanceLease>;
  select(intent: MachineMaintenanceIntent): Promise<string>;
  startAndConfirm(intent: MachineMaintenanceIntent, selectionSha256: string): Promise<MaintenanceStartup>;
  assertAuthenticated(intent: MachineMaintenanceIntent, startup: MaintenanceStartup): Promise<void>;
}

/** Explicit one-shot orchestration. No catch/retry/rollback/recovery: post-prepare failure stays pending. */
export class MachineMaintenanceCoordinator {
  constructor(private readonly platform: MachineMaintenancePlatform, private readonly ledger: MaintenanceLedger) {}

  async execute(request: MachineMaintenanceRequest): Promise<{ operationId: string } & MaintenanceStartup> {
    const intent = createMaintenanceIntent(request), coordinator = await this.platform.acquireCoordinator();
    try {
      await this.ledger.assertAbsent();
      const admission = await this.platform.closeAdmission();
      try { return await this.closed(intent); }
      finally { await admission.release(); }
    } finally { await coordinator.release(); }
  }

  private async closed(intent: MachineMaintenanceIntent): Promise<{ operationId: string } & MaintenanceStartup> {
    await this.platform.verify(intent);
    await this.platform.assertIdle(intent);
    await this.ledger.prepare(intent);
    await this.platform.stopAndConfirm(intent);
    const offline = await this.platform.acquireOfflineLocks();
    let selectionSha256: string;
    try {
      await this.platform.verify(intent);
      await this.platform.assertIdle(intent);
      selectionSha256 = checksum(await this.platform.select(intent));
      await this.ledger.authorizeStart(intent, selectionSha256);
    } finally { await offline.release(); }
    const startup = await this.platform.startAndConfirm(intent, selectionSha256);
    if (startup.selectionSha256 !== selectionSha256) throw new Error('Machine maintenance startup selection changed');
    await this.platform.assertAuthenticated(intent, startup);
    await this.ledger.complete(intent, startup.selectionSha256, startup.invocationId, startup.pid);

    return { operationId: intent.operationId, ...startup };
  }
}
