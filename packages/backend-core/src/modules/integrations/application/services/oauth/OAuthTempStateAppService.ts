import { inject, injectable } from "inversify";
import { OAuthTempStateRepository } from "../../../domain/ports/repositories/OAuthTempStateRepository.js";
import { OAuthTempState } from "../../../../../shared/domain/models/OAuthTempState.js";
import { IntegrationTypes } from "../../../infrastructure/di/types.js";
import { OAuthTempStateStore, OAuthTokenTempStateOptions } from "../../../../../shared/interfaces/OauthTokenStore.js";

@injectable()
export class OAuthTempStateAppService implements OAuthTempStateStore {
  constructor(@inject(IntegrationTypes.OAuthTempStateRepository) private readonly repo: OAuthTempStateRepository) {}

  createTempState(
    userId: string,
    state: string,
    opts: OAuthTokenTempStateOptions
  ): Promise<void> {
    return this.repo.createTempState(userId, state, opts);
  }

  getTempState(state: string): Promise<OAuthTempState | null> {
    return this.repo.getTempState(state);
  }

  consumeTempState(state: string): Promise<OAuthTempState | null> {
    return this.repo.consumeTempState(state);
  }

  updateTempState(state: string, updates: Partial<OAuthTempState>): Promise<void> {
    return this.repo.updateTempState(state, updates);
  }

  deleteTempState(state: string): Promise<void> {
    return this.repo.deleteTempState(state);
  }
}
