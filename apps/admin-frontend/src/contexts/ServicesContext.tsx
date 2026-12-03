import { createContext } from 'react';
import { AdminSystemService } from '../services/AdminSystemService';
import { AuthService } from '../services/AuthService';
import { AdminUserService } from '../services/AdminUserService';
import { UserService } from '../services/UserService';
import { ApiKeyService } from '../services/ApiKeyService';
import { CodeReviewService } from '../services/CodeReviewService';

export interface ServicesContextValue {
  authService: AuthService;
  adminSystemService: AdminSystemService;
  adminUserService: AdminUserService;
  userService: UserService;
  apiKeyService: ApiKeyService;
  codeReviewService: CodeReviewService;
}

export const ServicesContext = createContext<ServicesContextValue | null>(null);
