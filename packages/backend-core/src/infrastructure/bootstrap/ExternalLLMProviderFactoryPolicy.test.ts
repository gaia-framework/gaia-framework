import { expect } from "chai";
import {
  assertExternalProviderContinuationKey,
  validateExternalProviderFactoryRegistration,
} from "./ExternalLLMProviderFactoryPolicy.js";

const registration = {
  id: "acme",
  toolApprovals: {
    continuationCodec: {
      version: 1,
      encode: () => [],
      decode: () => null,
    },
  },
  create: () => ({ id: "acme" }),
};

describe("ExternalLLMProviderFactoryPolicy", () => {
  it("requires a stable AES-256 continuation key", () => {
    expect(() => assertExternalProviderContinuationKey("")).to.throw(
      "64-character hexadecimal continuation encryption key",
    );
    expect(() => assertExternalProviderContinuationKey("not-a-key")).to.throw(
      "64-character hexadecimal continuation encryption key",
    );
    expect(() => assertExternalProviderContinuationKey("ab".repeat(32))).not.to.throw();
  });

  it("validates provider identity, uniqueness, and codec version", () => {
    expect(() => validateExternalProviderFactoryRegistration(registration as never, new Set())).not.to.throw();
    expect(() => validateExternalProviderFactoryRegistration(
      { ...registration, id: "Invalid Provider" } as never,
      new Set(),
    )).to.throw("Invalid external LLM provider id");
    expect(() => validateExternalProviderFactoryRegistration(
      registration as never,
      new Set(["acme"]),
    )).to.throw("LLMProvider conflict");
    expect(() => validateExternalProviderFactoryRegistration({
      ...registration,
      toolApprovals: { continuationCodec: { ...registration.toolApprovals.continuationCodec, version: 0 } },
    } as never, new Set())).to.throw("invalid continuation codec version");
  });
});
