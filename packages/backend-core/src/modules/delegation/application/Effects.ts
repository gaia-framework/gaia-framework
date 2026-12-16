import { isRelease } from '../domain/ReleaseOperation.js';
import type { Evidence, Capabilities } from './Ports.js';
import type { Scope, Step } from '../domain/Assignment.js';
import { AppError } from '../../../shared/types/errorTypes.js';
export function permitted(c: Capabilities, kind: Step['kind']) {
  if (c.mode !== 'execute' || !c.enabled) return false;
  if (isRelease(kind)) return c.releaseActions?.includes(kind) === true;
  if (kind === 'workflow') return c.workflows === true;
  if (kind === 'remind') return !!c.reminders;
  return kind === 'draft-pr' && !!c.drafts;
}
export async function preview(
  owner: string,
  scope: Scope,
  kind: Step['kind'],
  label: string,
  proof: Evidence,
) {
  if (isRelease(kind)) {
    if (!proof.releasePreview) throw new AppError(403, 'GitHub release operations are unavailable.');
    return proof.releasePreview(owner, scope, label);
  }
  if (kind === 'workflow') {
    const w = await proof.workflow(owner, scope, label.slice(9));
    return {
      version: w.version,
      detail:
        w.name +
        ' · version ' +
        w.version +
        ' · empty input {}. May change external data. Requires separate approval.',
    };
  }
  if (!proof.preview) throw new AppError(403, 'This action is not available.');
  return { detail: await proof.preview(owner, scope, kind, label) };
}
