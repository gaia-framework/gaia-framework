import { createHash } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import type { FileHandle } from 'node:fs/promises';
import {
  sealRecoveryBundle,
  stageRecoveryBundle,
  verifyRecoveryBundleWithDigest,
  type RecoveryBundleIdentity,
  type RecoveryBundleManifest,
  type RecoveryComponent
} from '../bundle/RecoveryBundle.js';
import { withRecoveryStage } from '../bundle/RecoveryStageReader.js';

export const RECOVERY_COMPONENTS: readonly RecoveryComponent[] = [
  'machine-data',
  'application-database',
  'redis-data',
  'backend-config',
  'blob-data'
];

export interface RecoveryCut {
  id: string;
  authoritySha256: string;
}

export interface RecoveryPrerequisite {
  name: string;
  evidenceSha256: string;
}

export interface RecoveryCapturePlan {
  operationId: string;
  identity: RecoveryBundleIdentity;
  cut: RecoveryCut;
  applicationVersion: string;
  machineProtocolVersion: string;
  prerequisites: RecoveryPrerequisite[];
  keyRecoveryReference: string;
  machinePublicKeySha256: string;
  bundlePath: string;
}

export interface RecoveryDestination {
  component: RecoveryComponent;
  /** Exact operator-approved path or logical reference, never a credential-bearing DSN. */
  targetReference: string;
  approvalSha256: string;
}

export interface RecoveryRestorePlan extends RecoveryCapturePlan {
  bundleSha256: string;
  stagingParent: string;
  recipientId: string;
  destinations: RecoveryDestination[];
}

export interface RecoveryBackupRecord {
  version: 1;
  plan: RecoveryCapturePlan;
  manifest: RecoveryBundleManifest;
  bundleSha256: string;
}

export interface RecoveryRecordReference {
  path: string;
  sha256: string;
}

/** Lives outside every restored database, archive and target. Writes must be exclusive and durable. */
export interface RecoveryCatalog {
  prepareCapture(plan: RecoveryCapturePlan): Promise<RecoveryRecordReference>;
  completeCapture(record: RecoveryBackupRecord): Promise<RecoveryRecordReference>;
  claimRestore(plan: RecoveryRestorePlan): Promise<RecoveryBackupRecord>;
  checkpoint(operationId: string, phase: string, value: object): Promise<RecoveryRecordReference>;
  retire(backupId: string, operationId: string, evidenceSha256: string): Promise<void>;
}

export interface RecoveryAuthentication extends RecoveryBundleIdentity {
  recipientId: string;
  machinePublicKeySha256: string;
  reconciliationSha256: string;
  authenticationSha256: string;
  renewalSha256: string;
}

/** No implementation is inferred from an idle observation or a cooperative host lock.
 * acquire must install a crash-persistent admission denial and exclude API, worker, SQL,
 * Redis, blob and machine writers (including restart/alias paths) for this exact cut.
 * assertExcluded repeats that proof AND independently checks current/unretired authority.
 * close releases observation handles/locks only; it MUST NOT reopen admission on failure.
 */
export interface RecoverySession {
  assertExcluded(plan: RecoveryCapturePlan): Promise<void>;
  validatePrerequisites(plan: RecoveryCapturePlan): Promise<void>;
  capture(plan: RecoveryCapturePlan): Promise<{ capturedAt: string; components: Record<RecoveryComponent, string> }>;
  /** Must validate archive inventories and approved empty destinations before its first mutation.
   * Read only the supplied held descriptors. Never resolve a capture pathname again.
   * Partial extraction/import is retained; this method must not retry or roll back foreign state.
   */
  apply(
    plan: RecoveryRestorePlan,
    manifest: RecoveryBundleManifest,
    files: ReadonlyMap<RecoveryComponent, FileHandle>
  ): Promise<void>;
  /** Verify full SQL/config/identity/receipt/blob consistency and daemon-visible mount bindings. */
  reconcile(plan: RecoveryRestorePlan, manifest: RecoveryBundleManifest): Promise<string>;
  /** Management authentication and renewal only; workspace admission must still be closed. */
  authenticate(plan: RecoveryRestorePlan, reconciliationSha256: string): Promise<RecoveryAuthentication>;
  /** CAS-open only this recipient after freshly checking current assignment/renewal and the durable
   * admission authorization reference. Publication is not authorized by an old authentication alone. */
  admit(plan: RecoveryRestorePlan, authorization: RecoveryRecordReference): Promise<void>;
  close(): Promise<void>;
}

export interface RecoveryPlatform {
  /** Also verifies that the catalog is independent of restored targets and cannot be rolled back with them. */
  acquire(plan: RecoveryCapturePlan, intent: RecoveryRecordReference): Promise<RecoverySession>;
}

export interface RecoveryKeys {
  /** Resolve separately escrowed key material; no key bytes enter plans, records or errors. */
  withRecoveredKey<T>(reference: string, use: (key: Uint8Array) => Promise<T>): Promise<T>;
}

/** Operator use case, deliberately not mounted as a public route or enabled at process startup. */
export class RecoveryCoordinator {
  constructor(
    private readonly platform: RecoveryPlatform,
    private readonly catalog: RecoveryCatalog,
    private readonly keys: RecoveryKeys
  ) {}

  async capture(input: RecoveryCapturePlan): Promise<RecoveryBackupRecord> {
    const plan = structuredClone(input);
    validateCapturePlan(plan);
    const intent = await this.catalog.prepareCapture(structuredClone(plan));
    return this.inSession(plan, intent, async (session) => {
      await session.validatePrerequisites(structuredClone(plan));
      await session.assertExcluded(structuredClone(plan));
      const capture = await session.capture(structuredClone(plan));
      await session.assertExcluded(structuredClone(plan));
      const record = await this.keys.withRecoveredKey(plan.keyRecoveryReference, async (key) => {
        const manifest = await sealRecoveryBundle({
          capture: {
            ...plan.identity,
            ...capture,
            applicationVersion: plan.applicationVersion,
            machineProtocolVersion: plan.machineProtocolVersion,
            externalPrerequisites: plan.prerequisites.map((item) => item.name + ':' + item.evidenceSha256)
          },
          destination: plan.bundlePath,
          key
        });
        const verified = await verifyRecoveryBundleWithDigest({ path: plan.bundlePath, key, expected: plan.identity });
        requireRecovery(sameValue(manifest, verified.manifest), 'Recovery capture verification differs');
        return { version: 1 as const, plan, manifest, bundleSha256: verified.sha256 };
      });
      await session.assertExcluded(structuredClone(plan));
      await this.catalog.completeCapture(structuredClone(record));
      // Capture does not restart writers. Advancing them must first retire this cut externally.
      return record;
    });
  }

  async restore(input: RecoveryRestorePlan): Promise<{ operationId: string; authorization: RecoveryRecordReference }> {
    const plan = structuredClone(input);
    validateRestorePlan(plan);
    // The exclusive claim is the durable full restore intent and permanently consumes this backup.
    const backup = await this.catalog.claimRestore(structuredClone(plan));
    requireBackupMatches(backup, plan);
    const intent = await this.catalog.checkpoint(plan.operationId, 'claimed', { plan, backup });
    return this.inSession(plan, intent, (session) => this.restoreExcluded(plan, backup, session));
  }

  private async restoreExcluded(plan: RecoveryRestorePlan, backup: RecoveryBackupRecord, session: RecoverySession) {
    await session.validatePrerequisites(structuredClone(plan));
    await session.assertExcluded(structuredClone(plan));
    const stage = await this.keys.withRecoveredKey(plan.keyRecoveryReference, (key) =>
      stageRecoveryBundle({
        path: plan.bundlePath,
        key,
        expected: plan.identity,
        expectedBundleSha256: plan.bundleSha256,
        operationId: plan.operationId,
        stagingParent: plan.stagingParent
      })
    );
    requireRecovery(sameValue(stage.manifest, backup.manifest), 'Authenticated recovery manifest differs');
    await this.catalog.checkpoint(plan.operationId, 'staged', { stage });
    const reconciled = await withRecoveryStage(stage, async (files) => {
      await session.assertExcluded(structuredClone(plan));
      await this.catalog.checkpoint(plan.operationId, 'apply-intent', { destinations: plan.destinations });
      await session.apply(structuredClone(plan), structuredClone(stage.manifest), files);
      await session.assertExcluded(structuredClone(plan));
      const reconciled = await session.reconcile(structuredClone(plan), structuredClone(stage.manifest));
      requireDigest(reconciled);
      await this.catalog.checkpoint(plan.operationId, 'reconciled-unadmitted', { reconciliationSha256: reconciled });
      return reconciled;
    });

    return this.authorizeAdmission(plan, session, reconciled);
  }

  private async authorizeAdmission(plan: RecoveryRestorePlan, session: RecoverySession, reconciled: string) {
    const authentication = await session.authenticate(structuredClone(plan), reconciled);
    requireAuthentication(authentication, plan, reconciled);
    await session.assertExcluded(structuredClone(plan));
    // Retirement is durable BEFORE admission. Any uncertainty leaves this backup consumed and admission closed.
    await this.catalog.retire(plan.identity.backupId, plan.operationId, digest(authentication));
    const authorization = await this.catalog.checkpoint(plan.operationId, 'admission-authorized', {
      plan,
      authentication
    });
    await session.admit(structuredClone(plan), structuredClone(authorization));
    await this.catalog.checkpoint(plan.operationId, 'completed', { authorization });

    return { operationId: plan.operationId, authorization };
  }

  private async inSession<T>(
    plan: RecoveryCapturePlan,
    intent: RecoveryRecordReference,
    use: (session: RecoverySession) => Promise<T>
  ): Promise<T> {
    const session = await this.platform.acquire(structuredClone(plan), structuredClone(intent));
    try {
      return await use(session);
    } finally {
      await session.close();
    }
  }
}

export function validateCapturePlan(plan: RecoveryCapturePlan): void {
  for (const id of [
    plan.operationId,
    plan.identity.backupId,
    plan.identity.machineId,
    plan.identity.computerId,
    plan.cut.id
  ])
    requireUuid(id);
  requireRecovery(
    Number.isSafeInteger(plan.identity.assignmentGeneration) && plan.identity.assignmentGeneration > 0,
    'Invalid recovery assignment'
  );
  for (const value of [plan.applicationVersion, plan.machineProtocolVersion])
    requireRecovery(
      typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,127}$/.test(value),
      'Invalid recovery version'
    );
  for (const hash of [plan.cut.authoritySha256, plan.machinePublicKeySha256]) requireDigest(hash);
  requireReference(plan.keyRecoveryReference);
  requirePath(plan.bundlePath);
  requireRecovery(
    Array.isArray(plan.prerequisites) && plan.prerequisites.length > 0 && plan.prerequisites.length <= 64,
    'Recovery prerequisites required'
  );
  for (const prerequisite of plan.prerequisites) {
    requireReference(prerequisite.name);
    requireDigest(prerequisite.evidenceSha256);
  }
  requireRecovery(
    new Set(plan.prerequisites.map((item) => item.name)).size === plan.prerequisites.length,
    'Duplicate recovery prerequisite'
  );
}

export function validateRestorePlan(plan: RecoveryRestorePlan): void {
  validateCapturePlan(plan);
  requireDigest(plan.bundleSha256);
  requireUuid(plan.recipientId);
  requirePath(plan.stagingParent);
  requireRecovery(
    Array.isArray(plan.destinations) && plan.destinations.length === RECOVERY_COMPONENTS.length,
    'All restore destinations required'
  );
  for (const [index, name] of RECOVERY_COMPONENTS.entries()) {
    const target = plan.destinations[index];
    requireRecovery(target.component === name, 'Recovery destination order or membership differs');
    requireReference(target.targetReference);
    requireDigest(target.approvalSha256);
  }
  requireRecovery(
    new Set(plan.destinations.map((item) => item.targetReference)).size === RECOVERY_COMPONENTS.length,
    'Duplicate recovery destination'
  );
}

export function requireBackupMatches(record: RecoveryBackupRecord, plan: RecoveryRestorePlan): void {
  requireRecovery(record.version === 1, 'Unsupported recovery catalog version');
  validateCapturePlan(record.plan);
  requireDigest(record.bundleSha256);
  // A restore has its own operation identity, but cannot change the original capture authority or keys.
  requireRecovery(
    sameValue(captureBinding(record.plan), captureBinding(plan)) && record.bundleSha256 === plan.bundleSha256,
    'Recovery plan differs from external catalog'
  );
  requireManifestMatches(record.manifest, record.plan);
}

export function requireManifestMatches(manifest: RecoveryBundleManifest, plan: RecoveryCapturePlan): void {
  requireRecovery(
    manifest.format === 'gaia-quiesced-recovery' && manifest.version === 1,
    'Unsupported recovery manifest'
  );
  for (const key of ['backupId', 'machineId', 'computerId', 'assignmentGeneration'] as const) {
    requireRecovery(manifest[key] === plan.identity[key], 'Recovery manifest identity differs');
  }
  requireRecovery(
    manifest.applicationVersion === plan.applicationVersion &&
      manifest.machineProtocolVersion === plan.machineProtocolVersion,
    'Recovery compatibility differs'
  );
  requireRecovery(
    sameValue(
      manifest.externalPrerequisites,
      plan.prerequisites.map((item) => item.name + ':' + item.evidenceSha256)
    ),
    'Recovery prerequisites differ'
  );
}

function requireAuthentication(actual: RecoveryAuthentication, plan: RecoveryRestorePlan, reconciled: string): void {
  for (const key of ['backupId', 'machineId', 'computerId', 'assignmentGeneration'] as const)
    requireRecovery(actual[key] === plan.identity[key], 'Restored authentication identity differs');
  requireRecovery(
    actual.recipientId === plan.recipientId &&
      actual.machinePublicKeySha256 === plan.machinePublicKeySha256 &&
      actual.reconciliationSha256 === reconciled,
    'Restored recipient authority differs'
  );
  requireDigest(actual.authenticationSha256);
  requireDigest(actual.renewalSha256);
}

export function requireRecovery(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function requireDigest(value: string): void {
  requireRecovery(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'Invalid recovery evidence digest');
}

export function requireUuid(value: string): void {
  requireRecovery(
    typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value),
    'Invalid recovery operation identity'
  );
}

function requireReference(value: string): void {
  requireRecovery(
    typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 512 &&
      [...value].every((c) => {
        const code = c.codePointAt(0)!;
        return code >= 32 && code !== 127;
      }),
    'Invalid recovery reference'
  );
}

function requirePath(value: string): void {
  requireReference(value);
  requireRecovery(isAbsolute(value) && resolve(value) === value, 'Canonical absolute recovery path required');
}

export function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function captureBinding(plan: RecoveryCapturePlan): unknown[] {
  return [
    plan.identity.backupId,
    plan.identity.machineId,
    plan.identity.computerId,
    plan.identity.assignmentGeneration,
    plan.cut.id,
    plan.cut.authoritySha256,
    plan.applicationVersion,
    plan.machineProtocolVersion,
    plan.prerequisites.map((item) => [item.name, item.evidenceSha256]),
    plan.keyRecoveryReference,
    plan.machinePublicKeySha256,
    plan.bundlePath
  ];
}
