import React from "react";
import type { CurrentUser } from '@gaia-framework/browser-sdk';

export interface AuthContextValue {
  accessToken: string;
  setAccessToken: (accessToken: string) => void;
  useCookies: boolean;
  setUseCookies: (useCookies: boolean) => void;
  role: string;
  setRole: (role: string) => void;
  currentUser: CurrentUser | null;
  setCurrentUser: (user: CurrentUser | null) => void;
  authProvider: AuthProviderType;
  setAuthProvider: (provider: AuthProviderType) => void;
  loggedIn?: boolean;
  authResolved: boolean;
  setLoggedIn: (loggedIn: boolean) => void;
  login: (redirect?: string | null) => Promise<void>;
  clearAuthState: () => void;
}

export type AuthProviderType = 'msal' | 'apple' | 'google' | 'credentials' | null;

export const AuthContext = React.createContext<AuthContextValue | undefined>(undefined);
