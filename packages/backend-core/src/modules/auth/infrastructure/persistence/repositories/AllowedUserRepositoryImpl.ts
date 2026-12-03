import { inject, injectable } from 'inversify';
import AuthTypes from '../../di/types.js';
import { AllowedUser } from '../../../domain/models/AllowedUser.js';
import { AllowedUserDao } from '../dao/AllowedUserDao.js';
import { AllowedUserRepository } from '../../../domain/ports/repositories/AllowedUserRepository.js';

@injectable()
export class AllowedUserRepositoryImpl implements AllowedUserRepository {
  constructor(@inject(AuthTypes.AllowedUserDao) private readonly dao: AllowedUserDao) {}

  create(data: Omit<AllowedUser, 'id'>): Promise<AllowedUser> {
    return this.dao.create(data);
  }

  findByEmail(email: string): Promise<AllowedUser | null> {
    return this.dao.findByEmail(email);
  }

  findAll(): Promise<AllowedUser[]> {
    return this.dao.findAll();
  }

  deleteByEmail(email: string): Promise<void> {
    return this.dao.deleteByEmail(email);
  }
}