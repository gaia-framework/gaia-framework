import { inject, injectable } from 'inversify';
import AuthTypes from '../../../infrastructure/di/types.js';
import { AllowedUserAppService } from './AllowedUserAppService.js';
import { AllowedUserRepository } from '../../../domain/ports/repositories/AllowedUserRepository.js';

@injectable()
export class AllowedUserAppServiceImpl implements AllowedUserAppService {
  constructor(
    @inject(AuthTypes.AllowedUserRepository) private readonly allowedUserRepository: AllowedUserRepository
  ) {}

  async allowEmail(email: string, addedBy: string): Promise<void> {
    const existing = await this.allowedUserRepository.findByEmail(email);
    if (existing) return;

    await this.allowedUserRepository.create({
      email,
      addedBy,
      addedAt: new Date(),
    });
  }

  async removeEmail(email: string): Promise<void> {
    await this.allowedUserRepository.deleteByEmail(email);
  }

  async isAllowed(email: string): Promise<boolean> {
    const user = await this.allowedUserRepository.findByEmail(email);
    return !!user;
  }

  async listAllowed() {
    return this.allowedUserRepository.findAll();
  }
}