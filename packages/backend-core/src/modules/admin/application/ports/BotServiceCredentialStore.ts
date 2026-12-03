import type { ApiKey } from '../../../auth/domain/models/ApiKey.js';
import type { User } from '../../../user/domain/models/User.js';

export interface BotServiceCredentialStore {
  provision(user: User, apiKey: ApiKey): Promise<void>;
  rotate(serviceUserId: string, currentKeyId: string, replacement: ApiKey): Promise<void>;
  deleteService(serviceUserId: string): Promise<boolean>;
}
