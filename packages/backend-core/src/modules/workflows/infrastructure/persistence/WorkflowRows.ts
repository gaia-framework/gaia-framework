import { createHash } from 'node:crypto';
import type {
  Workflow,
  WorkflowVersion,
  WorkflowExecution,
  WorkflowStep,
  WorkflowEvent,
} from '../../domain/Workflow.js';
import { WorkflowError } from '../../domain/Workflow.js';
import { canonicalJson } from '../../domain/WorkflowInterpreter.js';

export interface ExecutionRow extends Omit<WorkflowExecution, 'input' | 'output' | 'contextScope' | 'binding'> {
  traceParent?: string | null;
  terminalReceipt?: string | null;
  descendantsAdmitted: number;
  binding: string | null;
  input: string;
  output: string | null;
  contextScope: string;
  admissionKey: string;
  requestHash: string;
  readyAt: string | null;
  leaseUntil: string | null;
  leaseToken: string | null;
}
export interface StepRow extends Omit<WorkflowStep, 'output' | 'mappedInput'> {
  mappedInput?: string | null;
  output: string | null;
  effectInput: string | null;
  winnerKey?: string | null;
  outcome?: string | null;
}
export interface VersionRow extends Omit<WorkflowVersion, 'definition' | 'resourceBindings'> {
  resourceBindings: string | null;
  definition: string;
  draftRevision: number;
  publishKey: string;
}
export interface DefinitionRow extends Omit<Workflow, 'draft' | 'resourceBindings'> {
  resourceBindings: string | null;
  draft: string;
}
export interface EventRow extends Omit<WorkflowEvent, 'payload'> {
  payload: string;
}
export const digest = (v: unknown) => createHash('sha256').update(canonicalJson(v)).digest('hex');
export const clock = () => new Date().toISOString();
export const later = (ms: number) => new Date(Date.now() + ms).toISOString();
export const missing = () => new WorkflowError(404, 'workflow_not_found', 'Workflow resource not found');
export const conflict = (message: string) => new WorkflowError(409, 'workflow_conflict', message);
export function definitionRow(row: DefinitionRow): Workflow {
  return { ...row, draft: JSON.parse(row.draft), resourceBindings: JSON.parse(row.resourceBindings ?? '{}') };
}
export function versionRow({ draftRevision: _, publishKey: __, ...row }: VersionRow): WorkflowVersion {
  return { ...row, definition: JSON.parse(row.definition), resourceBindings: JSON.parse(row.resourceBindings ?? '{}') };
}
export function executionRow({
  binding,
  descendantsAdmitted: _children,
  traceParent: _traceParent,
  terminalReceipt: _terminalReceipt,
  admissionKey: _,
  requestHash: __,
  readyAt: ___,
  leaseToken: ____,
  leaseUntil: _____,
  ...row
}: ExecutionRow): WorkflowExecution {
  return {
    ...row,
    ...(binding ? { binding: JSON.parse(binding) } : {}),
    cancelRequested: !!row.cancelRequested,
    runtimeHold: !!row.runtimeHold,
    input: JSON.parse(row.input),
    output: row.output === null ? null : JSON.parse(row.output),
    contextScope: JSON.parse(row.contextScope),
  };
}
export function stepRow({ effectInput: _, winnerKey: _winner, outcome: _outcome, ...row }: StepRow): WorkflowStep {
  return {
    ...row,
    mappedInput: row.mappedInput ? JSON.parse(row.mappedInput) : undefined,
    output: row.output === null ? null : JSON.parse(row.output),
  };
}
