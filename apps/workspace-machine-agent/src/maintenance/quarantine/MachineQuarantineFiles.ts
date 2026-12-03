import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import { MachineMaintenanceFiles } from '../activation/MachineMaintenanceFiles.js';
import { inspectionSnapshotDigest, type MaintenanceInspectionSnapshot, type MaintenanceInspectionReport } from '../inspection/MachineMaintenanceInspection.js';
import { MachineQuarantineStorage } from './MachineQuarantineStorage.js';
import { quarantineUnavailable, validateQuarantineIntent, type MachineQuarantineIntent, type MachineQuarantineRequest } from './MachineQuarantineIntent.js';

export interface QuarantineOriginal {
  snapshot: MaintenanceInspectionSnapshot; inspection: MaintenanceInspectionReport; inspectionSha256: string;
}

export class MachineQuarantineFiles {
  private readonly files = new MachineQuarantineStorage();

  constructor(private readonly directory = '/etc/gaia/workspace-machine-agent') {}

  async original(request: MachineQuarantineRequest): Promise<QuarantineOriginal> {
    await this.files.directory(this.directory);
    const snapshot = await new MachineMaintenanceFiles(this.directory).inspectionSnapshot(request.pendingSha256);
    if (snapshot.intent.installationId !== request.installationId || !snapshot.receipts.prepared) quarantineUnavailable();
    // First version deliberately supports only an unclaimed attempt; no previous disposition is adopted.
    const phases = Object.keys(snapshot.receipts);
    if (phases.some(phase => !['prepared', 'start'].includes(phase))) quarantineUnavailable();
    const expected = phases.map(phase => snapshot.intent.operationId + '.' + phase + '.json').sort((left, right) => Number(left > right) - Number(left < right));
    const history = (await readdir(join(this.directory, 'maintenance-history'))).sort((left, right) => Number(left > right) - Number(left < right));
    if (JSON.stringify(history) !== JSON.stringify(expected)) quarantineUnavailable();
    const bytes = await this.files.read(join(this.directory, 'maintenance-inspections', request.inspectionId + '.json'));
    if (digest(bytes) !== request.inspectionSha256) quarantineUnavailable();
    const inspection = JSON.parse(bytes) as MaintenanceInspectionReport & { inspectionId: string };
    assertInspection(inspection, request, snapshot);

    return { snapshot, inspection, inspectionSha256: digest(bytes) };
  }

  async prepare(intent: MachineQuarantineIntent): Promise<void> {
    await this.assertOriginal(intent);
    await this.files.absent(join(this.directory, 'quarantine-intent.json'));
    await this.files.createDirectory(join(this.directory, 'quarantine-history'));
    await this.files.write(join(this.directory, 'quarantine-intent.json'), intent);
  }

  async record(intent: MachineQuarantineIntent, phase: 'masked' | 'terminal', observations: object): Promise<void> {
    await this.assertOriginal(intent);
    if (await this.files.read(join(this.directory, 'quarantine-intent.json')) !== JSON.stringify(intent) + '\n') quarantineUnavailable();
    if (phase === 'terminal') await this.assertMaskedReceipt(intent, observations);
    await this.files.write(join(this.directory, 'quarantine-history', intent.dispositionId + '.' + phase + '.json'), {
      ...observations, version: 1, dispositionId: intent.dispositionId, intentSha256: digest(JSON.stringify(intent) + '\n'),
      disposition: 'abandoned_outcome_unknown', admissionAllowed: false });
  }

  async assertOriginal(intent: MachineQuarantineIntent): Promise<void> {
    validateQuarantineIntent(intent);
    if (quarantineOriginalDigest(await this.original(intent.request)) !== intent.snapshotSha256) quarantineUnavailable();
  }

  private async assertMaskedReceipt(intent: MachineQuarantineIntent, observations: object): Promise<void> {
    const masked = JSON.parse(await this.files.read(join(this.directory, 'quarantine-history', intent.dispositionId + '.masked.json')));
    if (masked.version !== 1 || masked.dispositionId !== intent.dispositionId || masked.intentSha256 !== digest(JSON.stringify(intent) + '\n')
      || masked.admissionAllowed !== false || masked.disposition !== 'abandoned_outcome_unknown') quarantineUnavailable();
    if (JSON.stringify(masked.mask) !== JSON.stringify((observations as { mask?: unknown }).mask)) quarantineUnavailable();
  }
}

export function quarantineOriginalDigest(original: QuarantineOriginal): string {
  return digest(JSON.stringify({ snapshotSha256: inspectionSnapshotDigest(original.snapshot), inspectionSha256: original.inspectionSha256 }));
}

function assertInspection(report: MaintenanceInspectionReport & { inspectionId: string }, request: MachineQuarantineRequest,
  snapshot: MaintenanceInspectionSnapshot): void {
  if (report.version !== 1 || report.kind !== 'machine-maintenance-inspection' || report.inspectionId !== request.inspectionId
    || report.resolutionAllowed !== false || report.gracefulApplicationDrainProven !== false || report.physicalWriterFenceProven !== false) quarantineUnavailable();
  if (inspectionSnapshotDigest(report.snapshot) !== inspectionSnapshotDigest(snapshot)
    || report.observations.selectionSha256 !== request.selectionSha256 || !Number.isFinite(Date.parse(report.observedAt))) quarantineUnavailable();
}
