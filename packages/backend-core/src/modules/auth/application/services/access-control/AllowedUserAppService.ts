import { AllowedUser } from '../../../domain/models/AllowedUser.js';

export interface AllowedUserAppService {
  allowEmail(email: string, addedBy: string): Promise<void>;
  removeEmail(email: string): Promise<void>;
  isAllowed(email: string): Promise<boolean>;
  listAllowed(): Promise<AllowedUser[]>;
}