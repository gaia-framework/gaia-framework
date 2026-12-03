import type { GaiaAuthOptions } from '@gaia-framework/browser-sdk';
import { UserService, type CurrentUser } from '../services/UserService';

const cookieSessionAuth: GaiaAuthOptions = {
  session: { mode: 'cookies' },
};

export const isAdminRole = (role?: string | null) => role === 'admin' || role === 'owner';

export interface ResolvedAdminSession {
  user: CurrentUser;
  useCookies: boolean;
}

export const resolveAdminSession = async (
  userService: UserService,
  accessToken: string,
): Promise<ResolvedAdminSession> => {
  const user = await userService.getMe(accessToken);
  if (!user) {
    throw new Error('User not found');
  }

  if (!isAdminRole(user.role)) {
    throw new Error('Access denied: admins and owners only.');
  }

  const useCookies = await (async () => {
    try {
      const cookieUserService = new UserService(cookieSessionAuth);
      const cookieUser = await cookieUserService.getMe();
      return Boolean(cookieUser && cookieUser.id === user.id && isAdminRole(cookieUser.role));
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