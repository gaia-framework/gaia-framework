import type { CodeReviewServiceUserAuthority } from "../../application/ports/CodeReviewServiceUserAuthority.js";
import type { UserAppService } from "../../../user/application/services/UserAppService.js";

export class UserCodeReviewServiceUserAuthority implements CodeReviewServiceUserAuthority {
  constructor(private readonly users: UserAppService) {}

  async isActiveServiceUser(userId: string): Promise<boolean> {
    const user = await this.users.findByUserId(userId);
    return user?.type === "service" && user.status === "active";
  }
}
