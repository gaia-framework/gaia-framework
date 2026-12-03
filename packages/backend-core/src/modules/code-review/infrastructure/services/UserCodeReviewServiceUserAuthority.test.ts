import { expect } from "chai";
import type { UserAppService } from "../../../user/application/services/UserAppService.js";
import { UserCodeReviewServiceUserAuthority } from "./UserCodeReviewServiceUserAuthority.js";

describe("UserCodeReviewServiceUserAuthority", () => {
  it("accepts only active service users returned by the user bounded context", async () => {
    let currentUser: { type: string; status: string } | null = {
      type: "service",
      status: "active",
    };
    const authority = new UserCodeReviewServiceUserAuthority({
      async findByUserId() { return currentUser; },
    } as unknown as UserAppService);

    expect(await authority.isActiveServiceUser("service-user")).to.equal(true);
    currentUser = { type: "human", status: "active" };
    expect(await authority.isActiveServiceUser("human-user")).to.equal(false);
    currentUser = { type: "service", status: "disabled" };
    expect(await authority.isActiveServiceUser("disabled-service-user")).to.equal(false);
    currentUser = null;
    expect(await authority.isActiveServiceUser("missing-user")).to.equal(false);
  });
});
