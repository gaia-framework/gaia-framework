import { expect } from "chai";
import {
  assertCodeReviewInstallationPermissions,
  type CodeReviewInstallationPermissionSet,
} from "./CodeReviewInstallationPolicy.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";

const installation: CodeReviewInstallationPermissionSet = Object.freeze({
  permissions: Object.freeze({
    metadata: "read",
    contents: "read",
    pull_requests: "write",
    checks: "write",
  }),
});

describe("CodeReviewInstallationPolicy", () => {
  it("accepts the minimum dedicated App permissions", () => {
    expect(() => assertCodeReviewInstallationPermissions(installation)).not.to.throw();
  });

  it("rejects an installation that cannot publish checks", () => {
    const action = () => assertCodeReviewInstallationPermissions({
      ...installation,
      permissions: { ...installation.permissions, checks: "read" },
    });
    expect(action).to.throw(CodeReviewValidationError, "checks:write");
  });
});
