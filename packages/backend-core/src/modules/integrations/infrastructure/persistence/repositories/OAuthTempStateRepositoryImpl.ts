import { inject, injectable } from "inversify";
import { OAuthTempStateRepository } from "../../../domain/ports/repositories/OAuthTempStateRepository.js";
import { OAuthTempStateDao } from "../dao/OAuthTempStateDao.js";
import { IntegrationTypes } from "../../di/types.js";
import { OAuthTempState } from "../../../../../shared/domain/models/OAuthTempState.js";
import { OAuthTokenTempStateOptions } from "../../../../../shared/interfaces/OauthTokenStore.js";

@injectable()
export class OAuthTempStateRepositoryImpl implements OAuthTempStateRepository {
  constructor(@inject(IntegrationTypes.OAuthTempStateDao) private readonly dao: OAuthTempStateDao) {}

  createTempState(
    userId: string,
    state: string,
    opts: OAuthTokenTempStateOptions
  ): Promise<void> {
    return this.dao.createTempState(userId, state, opts);
  }

  getTempState(state: string): Promise<OAuthTempState | null> {
    return this.dao.getTempState(state);
  }

  consumeTempState(state: string): Promise<OAuthTempState | null> {
    return this.dao.consumeTempState(state);
  }

  updateTempState(state: string, updates: Partial<OAuthTempState>): Promise<void> {
    return this.dao.updateTempState(state, updates);
  }

  deleteTempState(state: string): Promise<void> {
    return this.dao.deleteTempState(state);
  }
}
