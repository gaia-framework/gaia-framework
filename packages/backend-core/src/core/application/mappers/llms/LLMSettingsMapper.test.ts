import { expect } from "chai";
import { LLMSettingsMapper } from "./LLMSettingsMapper.js";
import { LLMSettingsSchema } from "../../../infrastructure/api/v1/requests/chat/LLMSettingsSchema.js";

describe("LLM settings transport", () => {
  for (const reasoningEffort of ["none", "minimal", "low", "medium", "high", "xhigh", "max"]) {
    it(`retains ${reasoningEffort} through validation and both DTO mappings`, () => {
      const parsed = LLMSettingsSchema.parse({ reasoningEffort, maxTokens: 4096, temperature: 0 });
      const mapped = LLMSettingsMapper.toDto(LLMSettingsMapper.toDomain(parsed));
      expect(mapped).to.include(parsed);
    });
  }
  it("rejects unknown efforts", () => {
    expect(LLMSettingsSchema.safeParse({ reasoningEffort: "ultra" }).success).to.equal(false);
  });
});
