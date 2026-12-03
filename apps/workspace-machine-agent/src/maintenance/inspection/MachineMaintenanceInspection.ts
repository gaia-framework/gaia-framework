import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { assertMachineReleaseId } from '../../release/installation/MachineReleaseStaging.js';
import { checksum, type MachineMaintenanceIntent } from '../activation/MachineMaintenanceIntent.js';
import type { MaintenanceLease } from '../activation/MachineMaintenanceCoordinator.js';

export interface MaintenanceInspectionRequest { installationId: string; pendingSha256: string; selectionSha256: string }
export interface MaintenanceInspectionSnapshot {
  intent: MachineMaintenanceIntent;
  pendingSha256: string;
  receipts: Record<string, { sha256: string; authorizerReferencePresent: boolean }>;
}
export interface MaintenanceInspectionObservations {
  selectionSha256: string;
  configurationSha256: string;
  bootstrapAuthoritySha256: string;
  installedAndBootstrapTreesVerified: true;
  existingIdentityAndRetainedIdleObserved: true;
  retainedDataReadOnlyInInspector: true;
  inspector: { pid: number; unit: string; invocationId: string };
  service: { unit: string; activeState: string; mainPid: number; invocationId: string; result: string; exitCode: string };
}
export interface MaintenanceInspectionReport {
  version: 1;
  kind: 'machine-maintenance-inspection';
  snapshot: MaintenanceInspectionSnapshot;
  observations: MaintenanceInspectionObservations;
  observedAt: string;
  resolutionAllowed: false;
  startupTicket: 'not_observed' | 'legacy_without_issuer' | 'issuer_reference_not_revalidated';
  gracefulApplicationDrainProven: false;
  physicalWriterFenceProven: false;
}
export interface MaintenanceInspectionLedger {
  inspectionSnapshot(expectedPendingSha256: string): Promise<MaintenanceInspectionSnapshot>;
  recordInspection(report: MaintenanceInspectionReport): Promise<{ inspectionId: string; sha256: string }>;
}
export interface MaintenanceInspectionPlatform {
  acquireCoordinator(): Promise<MaintenanceLease>;
  closeAdmission(): Promise<MaintenanceLease>;
  acquireOfflineLocks(): Promise<MaintenanceLease>;
  observe(request: MaintenanceInspectionRequest, snapshot: MaintenanceInspectionSnapshot): Promise<MaintenanceInspectionObservations>;
}

/** An explicit inspection under all four cooperative locks. It cannot resolve or reopen anything. */
export class MachineMaintenanceInspection {
  constructor(private readonly platform: MaintenanceInspectionPlatform, private readonly ledger: MaintenanceInspectionLedger) {}

  async execute(request: MaintenanceInspectionRequest): Promise<{ inspectionId: string; sha256: string }> {
    if (Object.keys(request).length !== 3) unavailable();
    parseInspectionArguments([request.installationId, request.pendingSha256, request.selectionSha256]);
    const coordinator = await this.platform.acquireCoordinator();
    try {
      const admission = await this.platform.closeAdmission();
      try { return await this.offline(request); } finally { await admission.release(); }
    } finally { await coordinator.release(); }
  }

  private async offline(request: MaintenanceInspectionRequest): Promise<{ inspectionId: string; sha256: string }> {
    const offline = await this.platform.acquireOfflineLocks();
    try {
      const snapshot = await this.ledger.inspectionSnapshot(request.pendingSha256);
      if (snapshot.intent.installationId !== request.installationId || snapshot.pendingSha256 !== request.pendingSha256) unavailable();
      const observations = await this.platform.observe(request, snapshot);
      if (observations.selectionSha256 !== request.selectionSha256) unavailable();
      if (inspectionSnapshotDigest(snapshot) !== inspectionSnapshotDigest(await this.ledger.inspectionSnapshot(request.pendingSha256))) unavailable();
      return await this.ledger.recordInspection({ version: 1, kind: 'machine-maintenance-inspection', snapshot, observations,
        observedAt: new Date().toISOString(), resolutionAllowed: false, startupTicket: ticket(snapshot),
        gracefulApplicationDrainProven: false, physicalWriterFenceProven: false });
    } finally { await offline.release(); }
  }
}

export function parseInspectionArguments(args: readonly string[]): MaintenanceInspectionRequest {
  if (args.length !== 3) unavailable();
  const [installationId, pendingSha256, selectionSha256] = args;
  assertMachineReleaseId(installationId);
  return { installationId, pendingSha256: checksum(pendingSha256), selectionSha256: checksum(selectionSha256) };
}

function ticket(snapshot: MaintenanceInspectionSnapshot): MaintenanceInspectionReport['startupTicket'] {
  const start = snapshot.receipts.start;
  if (!start) return 'not_observed';
  return start.authorizerReferencePresent ? 'issuer_reference_not_revalidated' : 'legacy_without_issuer';
}

export function inspectionSnapshotDigest(snapshot: MaintenanceInspectionSnapshot): string {
  const receipts = Object.entries(snapshot.receipts).sort(([one], [two]) => {
    if (one < two) return -1;
    if (one > two) return 1;
    return 0;
  });
  return digest(JSON.stringify({ ...snapshot, receipts }));
}

function unavailable(): never { throw new Error('Machine maintenance inspection references changed or are unavailable'); }
