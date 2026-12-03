import React, { type ReactNode, useMemo } from 'react';
import { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import { ServicesContext, type ServicesContextValue } from './ServicesContext';
import { AdminSystemService } from '../services/AdminSystemService';
import { AuthService } from '../services/AuthService';
import { AdminUserService } from '../services/AdminUserService';
import { UserService } from '../services/UserService';
import { ApiKeyService } from '../services/ApiKeyService';
import type { GaiaAuthOptions } from '@gaia-framework/browser-sdk';
import { config } from '../config/config';
import { CodeReviewService } from '../services/CodeReviewService';

interface ServicesProviderProps {
  children: ReactNode;
}

export const ServicesProvider: React.FC<ServicesProviderProps> = ({ children }) => {
  const services = useMemo<ServicesContextValue>(() => {
    const endpoint = `${config.apiBaseUrl}${config.apiBasePath}`;
    const auth: GaiaAuthOptions = {
      session: { mode: 'cookies' as const, clientId: 'gaia-admin-web' as const },
    };

    const gaiaFrameworkClient = new GaiaFrameworkClient({
      endpoint,
      auth,
    });

    const authService = new AuthService(gaiaFrameworkClient);
    const adminUserService = new AdminUserService(auth);
    const userService = new UserService(gaiaFrameworkClient);
    const apiKeyService = new ApiKeyService(gaiaFrameworkClient);
    const codeReviewService = new CodeReviewService(gaiaFrameworkClient);

    return {
      authService,
      adminSystemService: new AdminSystemService(gaiaFrameworkClient),
      adminUserService,
      userService,
      apiKeyService,
      codeReviewService,
    };
  }, []);

  return (
    <ServicesContext.Provider value={services}>
      {children}
    </ServicesContext.Provider>
  );
};
