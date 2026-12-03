import { User } from "../../models/User.js";

export interface UserCacheService {
  getUser(userId: string, name?: string, provider?: string): Promise<User>;
  setUser(userId: string, user: User): Promise<void>;
}