import type { Container } from 'inversify';
import type { CognitiveMemoryStore } from '../../../../core/domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { memoryActionFingerprint } from '../../../../core/application/services/memory/MemoryActionService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { LinkedAction } from '../../application/initiative/LinkedPlan.js';
import type { Candidate } from '../../domain/Insight.js';

const kinds = {
  create_reminder: 'reminder',
  create_watcher: 'watcher',
  create_workflow_draft: 'workflow_draft',
} as const;

// Mirror the native handler inputs. The memory reference belongs to the reservation key,
// not its payload. Workflow drafts also bind the conversation's project.
export function creationFingerprint(projectId: string | null, plan: object): string {
  if ('procedureMemoryId' in plan) {
    const { procedureMemoryId: _, ...draft } = plan;
    return memoryActionFingerprint({ ...draft, projectId });
  }
  if (!('commitmentMemoryId' in plan)) throw new Error('Missing linked commitment');
  const { commitmentMemoryId: _, ...payload } = plan;
  return memoryActionFingerprint(payload);
}

export async function confirmedCreation(
  container: Container,
  userId: string,
  candidate: Candidate,
  action: LinkedAction,
  fingerprint: string,
): Promise<boolean> {
  try {
    const store = container.get<CognitiveMemoryStore>(CoreTypes.CognitiveMemoryStore);
    const memoryId = candidate.key.split(':')[1];
    return (
      (await store.hasCreatedAction?.(userId, candidate.projectId, memoryId, kinds[action], fingerprint)) ===
      true
    );
  } catch {
    // A failed read, a disabled connector or withdrawn support never authorizes another effect.
    return false;
  }
}
