import { expect } from "chai";
import {
  classifyObjectStorageError,
  isMissingObjectStorageObject,
} from "./ObjectStorageLifecycleService.js";

describe("ObjectStorageLifecycleService", () => {
  it("classifies missing targets without exposing provider details", () => {
    expect(classifyObjectStorageError(
      Object.assign(new Error("The specified bucket does not exist"), {
        code: "NoSuchBucket",
      }),
    )).to.equal("target_missing");
  });

  it("distinguishes missing objects from authorization and availability failures", () => {
    expect(classifyObjectStorageError({ code: "NoSuchKey" })).to.equal(
      "object_missing",
    );
    expect(classifyObjectStorageError({ statusCode: 403 })).to.equal(
      "authorization_failed",
    );
    expect(classifyObjectStorageError({ code: "ECONNREFUSED" })).to.equal(
      "service_unavailable",
    );
    expect(isMissingObjectStorageObject({ code: "BlobNotFound" })).to.equal(true);
  });

  it("uses an unknown category for unrecognized provider failures", () => {
    expect(classifyObjectStorageError(new Error("provider-specific detail"))).to.equal(
      "unknown",
    );
  });

  it("classifies filesystem authorization and availability failures", () => {
    expect(classifyObjectStorageError(Object.assign(new Error("denied"), { code: "EACCES" })))
      .to.equal("authorization_failed");
    expect(classifyObjectStorageError(Object.assign(new Error("full"), { code: "ENOSPC" })))
      .to.equal("service_unavailable");
  });
});
