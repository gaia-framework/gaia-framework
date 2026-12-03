import { inject, injectable } from "inversify";
import { UserAccessProfile, UserAccessService } from "../../../../shared/application/services/authorization/UserAccessService.js";
import UserTypes from "../../infrastructure/di/types.js";
import { UserRepository } from "../../domain/ports/repositories/UserRepository.js";
import { UserIdentityRepository } from "../../domain/ports/repositories/UserIdentityRepository.js";

@injectable()
export class UserAccessServiceImpl implements UserAccessService {
  constructor(
    @inject(UserTypes.UserRepository) private readonly userRepository: UserRepository,
    @inject(UserTypes.UserIdentityRepository) private readonly userIdentityRepository: UserIdentityRepository,
  ) {}

  async getProfile(userId: string): Promise<UserAccessProfile | null> {
    const user = await this.userRepository.findByUserId(userId);
    if (!user) {
      return null;
    }

    const identities = await this.userIdentityRepository.findByUserId(userId);

    return {
      id: user.id,
      email: user.email,
      status: user.status,
      identities: identities.map((identity) => ({
        provider: identity.provider,
        providerUserId: identity.providerUserId,
        providerUsername: identity.providerUsername,
        providerDisplayName: identity.providerDisplayName,
        email: identity.email,
        verifiedAt: identity.verifiedAt,
      })),
    };
  }
}
