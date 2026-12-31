import type { CodeActivity, CodeCapabilities, CodeSession, DelegationMode } from '@gaia-framework/code-preview-client';
import type { AccessChoice } from '../components/repository/SessionAccess';
import { isActiveTask } from './taskStatus.ts';

type Destination = CodeCapabilities['targets'][number] | undefined;
type Capabilities = CodeCapabilities | null | undefined;

// When switching tasks the previous request may have resolved before the new
// one. Never use that previous session for the new task's composer or tools.
export function taskSelection(id: string, session: CodeSession | undefined, caps: Capabilities) {
  const selected = session?.id === id ? session : undefined;
  const openingTask = !!id && !selected && caps !== null;
  const listScope = caps ? (caps.draftScope ?? '') : undefined;
  return { selected, openingTask, listScope };
}

export function selectTurnModel(
  id: string,
  selected: CodeSession | undefined,
  caps: Capabilities,
  choice: { id: string; model: string } | undefined,
  model: string,
) {
  const override =
    selected && caps?.turnModels && choice?.id === id && caps.models?.includes(choice.model)
      ? choice.model
      : undefined;
  const currentModel = selected ? (override ?? selected.model) : model;
  return { currentModel, override };
}

export function findAgentTurn(
  id: string,
  inspected: { id: string; activity: CodeActivity } | undefined,
  selected?: CodeSession,
) {
  const chosen = inspected?.id === id ? inspected.activity : undefined;
  return chosen
    ? selected?.history?.find(t => t.activity?.id === chosen.id)?.activity ?? chosen
    : selected?.history?.reduceRight<CodeActivity | undefined>(
        (found, turn) => found ?? (turn.activity?.agents?.length ? turn.activity : undefined),
        undefined,
      );
}

export function latestActivity(selected: CodeSession | undefined, currentModel: string) {
  const currentActivity = selected?.history?.at(-1)?.activity;
  const context =
    currentModel === (selected?.history?.at(-1)?.model ?? selected?.model)
      ? currentActivity?.context
      : undefined;
  const reportedStop =
    selected?.state === 'stopped' &&
    currentActivity?.status === 'stopped' &&
    selected.history?.at(-1)?.summary === selected.message;
  return { currentActivity, context, reportedStop };
}

export function taskState(selected: CodeSession | undefined, caps: Capabilities, busy: boolean, attachmentCount: number) {
  const ready = selected?.state === 'review' && !busy;
  const active = isActiveTask(selected);
  const canSteer = !!(
    !attachmentCount &&
    caps?.steering &&
    selected?.steerable &&
    selected.attempt &&
    selected.state === 'running' &&
    !selected.approval &&
    !selected.routine
  );
  return { active, ready, canSteer };
}

export function workspaceChoice(
  id: string,
  caps: Capabilities,
  destination: Destination,
  delegation: DelegationMode | undefined,
  workspace: 'shared' | 'isolated' | 'advice' | undefined,
) {
  const canEdit = !!(!id && caps?.agentEdits && destination && (!destination.local || caps.localAgentEdits));
  const shared = canEdit && !!caps?.sharedAgentEdits;
  const scopeChoice = workspace ?? (shared ? 'shared' : 'advice');
  const agentWorkspace = delegation && canEdit && (scopeChoice === 'isolated' || (scopeChoice === 'shared' && shared))
    ? scopeChoice : undefined;
  const agentEdits = agentWorkspace ? true : undefined;
  return { canEdit, shared, agentWorkspace, agentEdits } as const;
}

export function sessionPermissions(
  id: string,
  caps: Capabilities,
  selected: CodeSession | undefined,
  destination: Destination,
  configured: AccessChoice | undefined,
) {
  const canConfigure = !selected?.routine && (!id || !!selected);
  const canDebug = !!(canConfigure && destination?.agentDebug);
  const sessionAccess = !!(caps?.sessionPermissions && canConfigure);
  const tools = sessionAccess ? (destination?.autoApproveTools ?? []) : [];
  const saved = sessionAccess ? selected?.permissions : undefined;
  const permissions: AccessChoice = configured ?? {
    debugging: saved?.debug && canDebug ? 'session' : 'off',
    autoApprove: !!saved?.autoApprove && tools.length > 0,
  };
  return { canDebug, sessionAccess, tools, permissions, saved };
}

export function runningId(selected?: CodeSession) {
  return selected?.state === 'running' && selected.attempt ? selected.id : undefined;
}
