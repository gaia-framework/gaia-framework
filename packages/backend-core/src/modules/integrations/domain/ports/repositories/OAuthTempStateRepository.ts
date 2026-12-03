import { OAuthTempState } from '../../../../../shared/domain/models/OAuthTempState.js';
import { OAuthTokenTempStateOptions } from '../../../../../shared/interfaces/OauthTokenStore.js';

export interface OAuthTempStateRepository {
  createTempState(
    userId: string,
    state: string,
    opts: OAuthTokenTempStateOptions
  ): Promise<void>;
  getTempState(state: string): Promise<OAuthTempState | null>;
  consumeTempState(state: string): Promise<OAuthTempState | null>;
  updateTempState(state: string, updates: Partial<OAuthTempState>): Promise<void>;
  deleteTempState(state: string): Promise<void>;
}
