import { inject, injectable } from 'inversify';
import { HumanAuthorizationSessionUnavailableError, type HumanAuthorizationSession,
  type HumanAuthorizationSessionLookup } from '../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import type { UserAppService } from '../../../user/application/services/UserAppService.js';
import UserTypes from '../../../user/infrastructure/di/types.js';
import type { AuthorizationSessionService } from '../../application/services/sessions/AuthorizationSessionService.js';
import AuthTypes from '../di/types.js';

/** Reuses the existing session store/status service and current account; it owns no authorization cache. */
@injectable()
export class HumanAuthorizationSessionLookupImpl implements HumanAuthorizationSessionLookup {
  constructor(@inject(UserTypes.UserAppService) private readonly users: Pick<UserAppService, 'findByUserId'>,
    @inject(AuthTypes.AuthorizationSessionService) private readonly sessions: Pick<AuthorizationSessionService, 'validateActive'>) {}

  async requireActive(session: HumanAuthorizationSession): Promise<void> {
    session = { ...session };
    if (!session.userId || !session.sessionId || !Number.isSafeInteger(session.authSessionVersion)
      || session.authSessionVersion < 0 || !Number.isFinite(session.accessExpiresAt) || session.accessExpiresAt <= Date.now()) refused();
    await this.requireAccount(session);
    if (!await this.sessions.validateActive(session.sessionId, session.userId, session.authSessionVersion)) refused();
    await this.requireAccount(session);
    if (session.accessExpiresAt <= Date.now()) refused();
  }

  private async requireAccount(session: HumanAuthorizationSession): Promise<void> {
    const user = await this.users.findByUserId(session.userId);
    if (user?.status !== 'active' || user.id !== session.userId || user.type === 'service'
      || (user.authSessionVersion ?? 0) !== session.authSessionVersion) refused();
  }
}

function refused(): never { throw new HumanAuthorizationSessionUnavailableError(); }
