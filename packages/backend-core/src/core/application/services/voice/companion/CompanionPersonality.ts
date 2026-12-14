import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { CognitiveMemoryStore } from '../../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import type { ContextScopeResolver } from '../../../../domain/ports/services/ContextScopeResolver.js';
import type { DirectionRequest } from '../../../../domain/models/voice/CompanionDirection.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { containsSensitiveConversationRecallText } from '../../../../domain/services/conversation-recall/ConversationRecallPolicy.js';
import { AdaptiveIdentityService } from '../../identity/AdaptiveIdentityService.js';

export type Personality = { preferences: string[]; traits: string[] };

export class CompanionScopeChanged extends AppError {
  constructor() {
    super(409, 'This Run has no eligible chat message.');
  }
}

function excerpts(values: string[]) {
  return [...new Set(values.map(value => value.trim()))]
    .filter(value => value.length > 0 && value.length <= 180 && !containsSensitiveConversationRecallText(value))
    .slice(0, 2);
}

/** Read eligible communication context for the authenticated session. No shadow
 * profile, stored reaction history, supporting records or caller-supplied scope. */
@injectable()
export class CompanionPersonality {
  constructor(
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes: Pick<ContextScopeResolver, 'resolve'>,
    @inject(CoreTypes.CognitiveMemoryStore) private readonly memory: Pick<CognitiveMemoryStore, 'explicitPreferences' | 'list'>,
    @inject(AdaptiveIdentityService) private readonly identity: Pick<AdaptiveIdentityService, 'companionTraits'>,
    @inject(CoreTypes.ConfigService) private readonly config: Pick<ConfigService, 'getOptionalBoolean'>,
  ) {}

  async read(userId: string, conversationId: string, expected?: DirectionRequest['runScope']): Promise<Personality | undefined> {
    const scope = await this.scopes.resolve(userId, conversationId);
    if (expected && (scope.projectId !== expected.projectId || !!scope.fresh !== expected.fresh))
      throw new CompanionScopeChanged();
    if (scope.fresh) return;
    const useMemory = this.config.getOptionalBoolean('memory.context.enabled') !== false;
    const [saved, learned, identity] = await Promise.all([
      useMemory ? this.memory.explicitPreferences(userId, scope) : [],
      useMemory ? this.memory.list(userId, scope, 'user_model') : [],
      this.identity.companionTraits(userId, conversationId, scope),
    ]);
    // An idle conversation can move while we collect the profile. The resolver
    // checks project membership, memory mode and freshness against the capture.
    if (expected) await this.scopes.resolve(userId, conversationId, scope);
    const preferences = excerpts([
      ...saved.map(item => item.content),
      ...learned.filter(item => item.state === 'stated' && !item.supersededAt).map(item => item.quote),
    ]);
    const traits = excerpts(identity);
    if (preferences.length || traits.length) return { preferences, traits };
  }
}
