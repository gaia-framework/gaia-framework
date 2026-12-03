import { GUI_CONTROL_NOT_ADMITTED, GUI_ACTIVITY_FRESH_ADMISSION } from '../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import type { WorkspaceGuiDispatchIdentity } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { Knex } from "knex";
import {
  RoutedInvocationBeginResult,
  RoutedInvocationMetadataStore,
  RoutedInvocationStatus,
} from "../../shared/application/services/routing/RoutedSocketInvocationRouter.js";

export type RoutedInvocationTable =
  | "connected_device_routed_invocations"
  | "workspace_routed_invocations"
  | "workspace_machine_routed_invocations"
  | "bot_delivery_routed_invocations";

export class KnexRoutedInvocationMetadataStore
implements RoutedInvocationMetadataStore {
  constructor(
    private readonly knex: Knex,
    private readonly table: RoutedInvocationTable,
  ) {}

  async begin(input: {
    invocationId: string;
    targetId: string;
    action: string;
    idempotencyKey: string;
    requestHash: string;
    ownerGeneration: number;
    deadlineAt: Date;
    freshGuiActivity?: true;
  }): Promise<RoutedInvocationBeginResult> {
    const now = new Date();
    const inserted = await this.knex(this.table)
      .insert({
        invocationId: input.invocationId,
        targetId: input.targetId,
        action: input.action,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        ownerGeneration: input.ownerGeneration,
        deadlineAt: input.deadlineAt,
        status: "pending",
        sanitizedErrorCode: input.freshGuiActivity && this.table === 'workspace_routed_invocations' ? GUI_ACTIVITY_FRESH_ADMISSION : null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflict()
      .ignore()
      .returning([
        "invocationId",
        "requestHash",
        "status",
        "deadlineAt",
        "sanitizedErrorCode",
      ]);
    const row = inserted[0] ?? await this.knex(this.table)
      .where({ invocationId: input.invocationId })
      .orWhere({ idempotencyKey: input.idempotencyKey })
      .first();
    if (!row) {
      throw new Error("Routed invocation metadata could not be created");
    }
    return {
      created: inserted.length > 0,
      invocationId: String(row.invocationId),
      requestHash: String(row.requestHash),
      status: row.status as RoutedInvocationStatus,
      deadlineAt: new Date(row.deadlineAt),
      ...(typeof row.resultHash === "string" ? { resultHash: row.resultHash } : {}),
      ...(typeof row.sanitizedErrorCode === "string" ? { sanitizedErrorCode: row.sanitizedErrorCode } : {}),
    };
  }

  /** Monotonic actual send boundary, shared by all owners and reconnect deliveries. */
  async enterGuiActivityDispatch(input: WorkspaceGuiDispatchIdentity): Promise<boolean> {
    if (this.table !== 'workspace_routed_invocations') return false;
    const changed = await this.knex(this.table).where(input).where({ status: 'pending' })
      .update({ status: 'dispatched', sanitizedErrorCode: null, updatedAt: this.knex.fn.now() });
    if (changed === 1) return true;
    const previous = await this.knex(this.table).where(input).first('status');
    return previous?.status === 'dispatched';
  }

  /** Only a genuinely new claim's never-entered row can mint a no-effects result. */
  async refuseOriginalGuiActivity(input: WorkspaceGuiDispatchIdentity): Promise<boolean> {
    if (this.table !== 'workspace_routed_invocations') return false;
    const changed = await this.knex(this.table).where(input)
      .where({ status: 'pending', sanitizedErrorCode: GUI_ACTIVITY_FRESH_ADMISSION })
      .update({ status: 'failed', sanitizedErrorCode: GUI_CONTROL_NOT_ADMITTED,
        resultHash: null, completedAt: this.knex.fn.now(), updatedAt: this.knex.fn.now() });
    return changed === 1;
  }

  async update(input: {
    invocationId: string;
    status: RoutedInvocationStatus;
    resultHash?: string;
    sanitizedErrorCode?: string;
    completedAt?: Date;
  }): Promise<void> {
    const query = this.knex(this.table).where({ invocationId: input.invocationId });
    if (this.table === 'workspace_routed_invocations') query.where(function () {
      this.whereNot('status', 'failed').orWhereNull('sanitizedErrorCode').orWhereNot('sanitizedErrorCode', GUI_CONTROL_NOT_ADMITTED);
    });
    await query.update({
        status: input.status,
        resultHash: input.resultHash ?? null,
        sanitizedErrorCode: input.sanitizedErrorCode ?? null,
        completedAt: input.completedAt ?? null,
        updatedAt: new Date(),
      });
  }
}
