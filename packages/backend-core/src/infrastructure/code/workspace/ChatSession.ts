import { importPolicy } from './ManagedRepositories.js';
import { resolveTarget } from './RelatedRepositories.js';
import { requireCode, type Config, type Grant } from '../../../modules/code/domain/Session.js';

export const chatTarget = '@chat';

export function canChat(config: Config, owner: string) {
  return !!owner && (!!importPolicy(config, owner) || config.targets.some(grant => grant.users.includes(owner)) ||
    (Array.isArray(config.chatUsers) && config.chatUsers.includes(owner)));
}

// Only for session authorization and journal policy. Never advertise as a checkout.
export function chatGrant(owner: string): Grant {
  return { id: chatTarget, name: 'Chat', branch: '', users: [owner], test: '' };
}

// Suggestions are advisory. Never guess which host a duplicate display name refers to.
export function suggestRepository(targets: Grant[], value: string) {
  if (targets.some(target => target.id === value)) return resolveTarget(targets, value);
  const names = targets.filter(target => target.name === value);
  if (names.length === 1) return names[0];
  return resolveTarget(targets, value);
}

export function checkChatInput(body: Record<string, unknown>, attaching: boolean) {
  const keys = ['prompt', 'requestId', 'model', 'reasoningEffort', 'version'];
  if (attaching) keys.push('targetId', 'branchName', 'baseBranch', 'accessMode', 'additionalTargetIds', 'expectedBase');
  else keys.push('chatOnly');
  requireCode(Object.keys(body).every(key => keys.includes(key) || body[key] === undefined),
    'Choose a repository before using workspace options.', 422);
}

export function codeWebOrigin(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\/[^/?#@\\\s]+\/?$/i.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.port === '0' ? undefined : url.origin;
  } catch {
    return undefined;
  }
}
