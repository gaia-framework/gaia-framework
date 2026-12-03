import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import type { MaintenanceLease } from '../activation/MachineMaintenanceCoordinator.js';
import type { MaintenanceAuthorizerReference } from '../activation/MachineMaintenanceAuthorizer.js';
import type { MaintenanceInspectionObservations } from '../inspection/MachineMaintenanceInspection.js';
import { createQuarantineIntent, validateQuarantineRequest, quarantineUnavailable, type MachineQuarantineRequest, type MachineQuarantineIntent } from './MachineQuarantineIntent.js';
import { quarantineOriginalDigest, type QuarantineOriginal } from './MachineQuarantineFiles.js';
import type { QuarantineMask } from './LinuxMachineUnitQuarantine.js';

export interface QuarantineObservations extends MaintenanceInspectionObservations { retainedStateSha256: string; installationSha256: string }
export interface QuarantineLedger {
  original(request: MachineQuarantineRequest): Promise<QuarantineOriginal>;
  prepare(intent: MachineQuarantineIntent): Promise<void>;
  assertOriginal(intent: MachineQuarantineIntent): Promise<void>;
  record(intent: MachineQuarantineIntent, phase: 'masked' | 'terminal', observations: object): Promise<void>;
}
export interface QuarantinePlatform {
  acquireCoordinator(): Promise<MaintenanceLease>; closeAdmission(): Promise<MaintenanceLease>; acquireOfflineLocks(): Promise<MaintenanceLease>;
  observe(request: MachineQuarantineRequest, original: QuarantineOriginal, mask?: QuarantineMask): Promise<QuarantineObservations>;
  captureIssuer(request: MachineQuarantineRequest): Promise<MaintenanceAuthorizerReference>;
  assertIssuer(issuer: MaintenanceAuthorizerReference, request: MachineQuarantineRequest): Promise<void>;
  createMask(): Promise<QuarantineMask>;
  reloadAndVerify(mask: QuarantineMask): Promise<void>;
}

/** An abandoned attempt stays uncertain. Even terminal quarantine grants no admission or successor. */
export class MachineQuarantineCoordinator {
  constructor(private readonly platform: QuarantinePlatform, private readonly ledger: QuarantineLedger) {}

  async execute(request: MachineQuarantineRequest): Promise<{ dispositionId: string; admissionAllowed: false }> {
    validateQuarantineRequest(request);
    const coordinator = await this.platform.acquireCoordinator();
    try {
      const admission = await this.platform.closeAdmission();
      try {
        const offline = await this.platform.acquireOfflineLocks();
        try { return await this.quarantine(request); } finally { await offline.release(); }
      } finally { await admission.release(); }
    } finally { await coordinator.release(); }
  }

  private async quarantine(request: MachineQuarantineRequest): Promise<{ dispositionId: string; admissionAllowed: false }> {
    const original = await this.ledger.original(request), observed = await this.platform.observe(request, original);
    assertInspectedAuthority(original.inspection.observations, observed);
    const issuer = await this.platform.captureIssuer(request);
    const intent = createQuarantineIntent(request, quarantineOriginalDigest(original), digest(JSON.stringify(observed)), issuer);
    await this.ledger.prepare(intent);
    await this.platform.assertIssuer(issuer, request);
    await this.ledger.assertOriginal(intent);
    assertSameAuthority(observed, await this.platform.observe(request, original));
    await this.platform.assertIssuer(issuer, request);
    await this.ledger.assertOriginal(intent);
    const mask = await this.platform.createMask();
    await this.platform.reloadAndVerify(mask);
    await this.platform.assertIssuer(issuer, request);
    await this.ledger.assertOriginal(intent);
    await this.ledger.record(intent, 'masked', { mask });
    const after = await this.platform.observe(request, original, mask);
    assertSameAuthority(observed, after);
    await this.platform.assertIssuer(issuer, request);
    await this.ledger.assertOriginal(intent);
    await this.ledger.record(intent, 'terminal', { mask, observations: after, gracefulApplicationDrainProven: false, physicalWriterFenceProven: false });

    return { dispositionId: intent.dispositionId, admissionAllowed: false };
  }
}

function assertSameAuthority(before: QuarantineObservations, after: QuarantineObservations): void {
  assertInspectedAuthority(before, after);
  if (before.retainedStateSha256 !== after.retainedStateSha256
    || before.installationSha256 !== after.installationSha256) quarantineUnavailable();
}

function assertInspectedAuthority(before: MaintenanceInspectionObservations, after: MaintenanceInspectionObservations): void {
  if (before.selectionSha256 !== after.selectionSha256 || before.configurationSha256 !== after.configurationSha256
    || before.bootstrapAuthoritySha256 !== after.bootstrapAuthoritySha256) quarantineUnavailable();
  if (before.service.unit !== after.service.unit) quarantineUnavailable();
  if (after.retainedDataReadOnlyInInspector !== true || after.installedAndBootstrapTreesVerified !== true
    || after.existingIdentityAndRetainedIdleObserved !== true || after.service.activeState !== 'inactive' || after.service.mainPid !== 0) quarantineUnavailable();
}
