import type { WorkspaceGuiBinding } from '../../../domain/models/WorkspaceGuiControl.js';
import type { WorkspaceCommandResponse } from '../../../../../shared/utils/workspaceCommandResult.js';

/** Original journal identity also covers typed workspace activities, not only GUI input.
 * It has no controller epoch; epochs belong only to pending input authority. */
export interface WorkspaceGuiCommandIdentity {
  readonly commandId: string;
  readonly requestHash: string;
  readonly action: string;
}

export interface WorkspaceGuiTerminalReceipt {
  readonly binding: WorkspaceGuiBinding;
  readonly commandId: string;
  readonly requestHash: string;
  readonly status: 'completed';
  readonly response: WorkspaceCommandResponse;
}

export interface WorkspaceGuiWheelReceiptConsumer<T> {
  requireHumanSession(): Promise<void>;
  consume(receipt: WorkspaceGuiTerminalReceipt): Promise<T>;
}

/**
 * Trusted read-only adapter contract, never a transport/body-supplied receipt.
 * It must authenticate the original supervisor journal and bind its workspace and
 * executor generation to this request. It may not dispatch/retry input, infer a
 * receipt from a timeout/cancellation, or accept another generation's journal.
 * A delivery adapter must enforce these conditions using accepting-socket provenance,
 * rather than fields asserted by a runner payload.
 */
export interface WorkspaceGuiTerminalReceiptReader {
  /** For a wheel already admitted by the human. Check the session and workspace before
   * each journal request and immediately before consuming its verified terminal receipt. */
  withOriginalWheelReceipt?<T>(binding: WorkspaceGuiBinding, input: WorkspaceGuiCommandIdentity, signal: AbortSignal | undefined,
    mode: 'once' | undefined, consumer: WorkspaceGuiWheelReceiptConsumer<T>, delivery?: Promise<unknown>): Promise<T | null>;
  supportsGuiReceiptWait?(binding: WorkspaceGuiBinding): boolean;
  findOriginalTerminalReceipt(binding: WorkspaceGuiBinding, input: WorkspaceGuiCommandIdentity,
    signal?: AbortSignal, mode?: 'once'): Promise<WorkspaceGuiTerminalReceipt | null>;
}
