import { z } from 'zod';
import { AgentToServerSchema, ServerToAgentSchema } from './previousSessionFrames.js';
import { MachineFrameError, MAX_MACHINE_FRAME_BYTES } from '../session/messages.js';
import { MachineCapacityReportFrameSchema } from '../capacity/capacity.js';
import { ClosedCapacityAgentFrameSchema, ClosedCapacityServerFrameSchema } from '../capacity/closedCapacityReconciliation.js';

import { PendingMachineCapacityDispatchFrameSchema, PendingMachineCapacityInstalledFrameSchema, PendingMachineCapacityRequestFrameSchema } from '../capacity/pendingCapacityPolicy.js';

// v2 workload dispatch/retirement stays closed; only strict pending and closed-reconciliation DATA are registered.
const management = z.union([AgentToServerSchema, MachineCapacityReportFrameSchema, PendingMachineCapacityInstalledFrameSchema, PendingMachineCapacityRequestFrameSchema, ClosedCapacityAgentFrameSchema]);
const serverManagement = z.union([ServerToAgentSchema, PendingMachineCapacityDispatchFrameSchema, ClosedCapacityServerFrameSchema]);
export type MachineManagementServerFrame = z.infer<typeof serverManagement>;
export type MachineManagementAgentFrame = z.infer<typeof management>;
export function parseMachineManagementServerFrame(text: string): MachineManagementServerFrame {
  if (Buffer.byteLength(text, 'utf8') > MAX_MACHINE_FRAME_BYTES) throw new MachineFrameError('Machine frame exceeds limit');
  try { return serverManagement.parse(JSON.parse(text) as unknown); }
  catch { throw new MachineFrameError('Invalid machine frame'); }
}

export function parseMachineManagementAgentFrame(text: string): MachineManagementAgentFrame {
  if (Buffer.byteLength(text, 'utf8') > MAX_MACHINE_FRAME_BYTES) throw new MachineFrameError('Machine frame exceeds limit');
  try { return management.parse(JSON.parse(text) as unknown); }
  catch { throw new MachineFrameError('Invalid machine frame'); }
}
