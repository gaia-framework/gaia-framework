import { digest } from '../../release/manifest/MachineReleaseInventory.js';
import type { MaintenanceLease } from '../activation/MachineMaintenanceCoordinator.js';
import type { MaintenanceAuthorizerReference } from '../activation/MachineMaintenanceAuthorizer.js';
import { checksum } from '../activation/MachineMaintenanceIntent.js';
import { createSuccessorHandoff, createSuccessorPreparation, successorUnavailable, validateSuccessorHandoffRequest,
  validateSuccessorPreparationRequest, type NativeSuccessorRecipient, type SuccessorHandoffIntent, type SuccessorHandoffRequest,
  type SuccessorPreparationIntent, type SuccessorPreparationReceipt, type SuccessorPreparationRequest, type SuccessorSnapshot } from './MachineSuccessorIntent.js';

export interface SuccessorLedger {
  prepare(intent: SuccessorPreparationIntent): Promise<void>;
  prepared(intent: SuccessorPreparationIntent, receipt: SuccessorPreparationReceipt): Promise<void>;
  readPrepared(request: SuccessorHandoffRequest): Promise<{ preparation: SuccessorPreparationIntent; prepared: SuccessorPreparationReceipt }>;
  authorize(intent: SuccessorHandoffIntent): Promise<void>;
  ticket(intent: SuccessorHandoffIntent): Promise<void>;
  assertClaim(intent: SuccessorHandoffIntent, recipient: NativeSuccessorRecipient): Promise<void>;
  complete(intent: SuccessorHandoffIntent, recipient: NativeSuccessorRecipient): Promise<string>;
}
export interface SuccessorPlatform {
  acquireCoordinator(): Promise<MaintenanceLease>;
  closeAdmission(): Promise<MaintenanceLease>;
  acquireOfflineLocks(): Promise<MaintenanceLease>;
  observePreparation(request: SuccessorPreparationRequest, preparedIntent?: SuccessorPreparationIntent): Promise<SuccessorSnapshot>;
  captureIssuer(request: SuccessorPreparationRequest | SuccessorHandoffRequest): Promise<MaintenanceAuthorizerReference>;
  assertIssuer(issuer: MaintenanceAuthorizerReference, request: SuccessorPreparationRequest | SuccessorHandoffRequest): Promise<void>;
  provision(intent: SuccessorPreparationIntent): Promise<SuccessorPreparationReceipt>;
  verifyPrepared(preparation: SuccessorPreparationIntent, prepared: SuccessorPreparationReceipt, phase: 'offline' | 'running', expectedStateSha256?: string): Promise<void>;
  assertHandoffSource(intent: SuccessorHandoffIntent): Promise<string>;
  stopAndConfirm(intent: SuccessorHandoffIntent): Promise<void>;
  startAndConfirm(intent: SuccessorHandoffIntent): Promise<NativeSuccessorRecipient>;
  assertAuthenticated(intent: SuccessorHandoffIntent, recipient: NativeSuccessorRecipient): Promise<void>;
}

/** Explicit one-shot preparation and fresh handoff/restart. No resume, rollback, adoption or retry. */
export class MachineSuccessorCoordinator {
  constructor(private readonly platform: SuccessorPlatform, private readonly ledger: SuccessorLedger) {}

  async prepare(request: SuccessorPreparationRequest): Promise<{ successorId: string; preparationSha256: string }> {
    validateSuccessorPreparationRequest(request);
    return this.closed(async () => {
      const offline = await this.platform.acquireOfflineLocks();
      try { return await this.prepareOffline(request); } finally { await offline.release(); }
    });
  }

  private async prepareOffline(request: SuccessorPreparationRequest): Promise<{ successorId: string; preparationSha256: string }> {
    const snapshot = await this.platform.observePreparation(request), issuer = await this.platform.captureIssuer(request);
    const intent = createSuccessorPreparation(request, snapshot, issuer);
    await this.ledger.prepare(intent); // Private intent and parent durable before any recipient/tree/unit mutation.
    await this.platform.assertIssuer(issuer, request);
    assertSnapshot(snapshot, await this.platform.observePreparation(request, intent));
    const receipt = await this.platform.provision(intent);
    await this.platform.assertIssuer(issuer, request);
    await this.platform.verifyPrepared(intent, receipt, 'offline');
    await this.ledger.prepared(intent, receipt);

    return { successorId: intent.successorId, preparationSha256: receipt.preparationSha256 };
  }

  async handoff(request: SuccessorHandoffRequest): Promise<{ operationId: string; completionSha256: string; recipient: NativeSuccessorRecipient }> {
    validateSuccessorHandoffRequest(request);
    return this.closed(async () => {
      const { preparation, prepared } = await this.ledger.readPrepared(request);
      const issuer = await this.platform.captureIssuer(request);
      const intent = createSuccessorHandoff(request, preparation, prepared, issuer);
      intent.retainedStateSha256 = checksum(await this.platform.assertHandoffSource(intent));
      await this.ledger.authorize(intent); // Durable fresh intent before an explicitly requested restart can stop anything.
      await this.platform.assertIssuer(issuer, request);
      if (request.action === 'restart') await this.platform.stopAndConfirm(intent);
      await this.startTicket(intent);
      return this.finishHandoff(intent);
    });
  }

  private async startTicket(intent: SuccessorHandoffIntent): Promise<void> {
    const offline = await this.platform.acquireOfflineLocks();
    try {
      await this.platform.verifyPrepared(intent.preparation, intent.prepared, 'offline', intent.retainedStateSha256);
      await this.platform.assertIssuer(intent.issuer, intent.request);
      await this.ledger.ticket(intent);
    } finally { await offline.release(); }
    // release.lock and agent.lock MUST be free before the verified recipient starts.
    // maintenance.lock and exclusive operations.lock remain owned by closed().
  }

  private async finishHandoff(intent: SuccessorHandoffIntent): Promise<{ operationId: string; completionSha256: string; recipient: NativeSuccessorRecipient }> {
    await this.platform.assertIssuer(intent.issuer, intent.request);
    const recipient = await this.platform.startAndConfirm(intent);
    await this.ledger.assertClaim(intent, recipient);
    await this.platform.assertAuthenticated(intent, recipient);
    await this.platform.verifyPrepared(intent.preparation, intent.prepared, 'running', intent.retainedStateSha256);
    await this.platform.assertIssuer(intent.issuer, intent.request);
    await this.ledger.assertClaim(intent, recipient);
    const completionSha256 = await this.ledger.complete(intent, recipient);

    return { operationId: intent.operationId, completionSha256, recipient };
  }

  private async closed<T>(work: () => Promise<T>): Promise<T> {
    const coordinator = await this.platform.acquireCoordinator();
    try {
      const admission = await this.platform.closeAdmission();
      try { return await work(); } finally { await admission.release(); }
    } finally { await coordinator.release(); }
  }
}

function assertSnapshot(expected: SuccessorSnapshot, current: SuccessorSnapshot): void {
  if (digest(JSON.stringify(expected)) !== digest(JSON.stringify(current))) successorUnavailable();
}
