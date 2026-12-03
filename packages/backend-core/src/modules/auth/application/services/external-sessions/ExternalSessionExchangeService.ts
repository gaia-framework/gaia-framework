import type { User } from '../../../../user/domain/models/User.js';
import type { BotExternalIdentityProvider } from '../../../../../shared/types/BotServiceAuthority.js';

export { BOT_EXTERNAL_IDENTITY_PROVIDERS } from '../../../../../shared/types/BotServiceAuthority.js';
export type { BotExternalIdentityProvider } from '../../../../../shared/types/BotServiceAuthority.js';

export interface ExternalSessionExchangeInput {
  actor: User;
  actorApiKeyId: string;
  provider: BotExternalIdentityProvider;
  providerUserId: string;
}

export type ExternalSessionExchangeResult =
  | { linked: false }
  | {
      linked: true;
      user: { id: string };
      access_token: string;
      token_type: 'bearer';
      expires_in: 900;
    };

export interface ExternalSessionExchangeService {
  exchange(input: ExternalSessionExchangeInput): Promise<ExternalSessionExchangeResult>;
  isDelegatedActorActive(actorServiceUserId: string, apiKeyId: string): Promise<boolean>;
}
