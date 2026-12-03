import type { GaiaAuthOptions } from '@gaia-framework/browser-sdk';
import { UserService, type CurrentUser } from '../services/UserService';

const cookieSessionAuth: GaiaAuthOptions = {
  session: { mode: 'cookies' },
};

export interface ResolvedUserSession {
  user: CurrentUser;
  useCookies: boolean;
}

export const resolveUserSession = async (
  userService: UserService,
  accessToken: string,
): Promise<ResolvedUserSession> => {
  const user = await userService.getMe(accessToken);
  if (!user) {
    throw new Error('User not found');
  }

  const useCookies = await (async () => {
    try {
      const cookieUserService = new UserService(cookieSessionAuth);
      const cookieUser = await cookieUserService.getMe();
      return Boolean(cookieUser && cookieUser.id === user.id);
    } catch {
      return false;
    }
  })();

  return {
    user,
    useCookies,
  };
};

export const isTokenExpired = (expiresAt: string) => {
  const currentTime = new Date().toISOString();
  return currentTime > expiresAt;
};