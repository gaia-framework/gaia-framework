import { AllowedUser } from '../../models/AllowedUser.js';

export interface AllowedUserRepository {
  create(user: Omit<AllowedUser, 'id'>): Promise<AllowedUser>;
  findByEmail(email: string): Promise<AllowedUser | null>;
  findAll(): Promise<AllowedUser[]>;
  deleteByEmail(email: string): Promise<void>;
}