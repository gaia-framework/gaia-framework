import { expect } from "chai";
import { LLMInfoMapper } from "./LLMInfoMapper.js";
import { LLMInfo } from "../../../domain/models/llms/LLMInfo.js";
import { LLMInfoDto } from "../../dtos/llms/responses/LLMInfoDto.js";

describe("LLMInfoMapper", () => {
  const domainObj: LLMInfo = {
    id: "openai/model-1",
    providerModel: "gpt-4",
    displayName: "GPT-4",
    provider: "openai",
    type: "llm",
    maxContextLength: 8192,
    maxOutputTokens: 2048,
    supportsTools: true,
    supportsReasoning: true,
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    defaultSettings: { temperature: 0.7 }
  };

  const dtoObj: LLMInfoDto = {
    id: "openai/model-1",
    providerModel: "gpt-4",
    displayName: "GPT-4",
    provider: "openai",
    type: "llm",
    maxContextLength: 8192,
    maxOutputTokens: 2048,
    supportsTools: true,
    supportsReasoning: true,
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
    defaultSettings: { temperature: 0.7 }
  };

  describe("toDto", () => {
    it("should map domain to DTO correctly", () => {
      const result = LLMInfoMapper.toDto(domainObj);
      expect(result).to.deep.equal(dtoObj);
    });

    it("should preserve all fields when mapping domain to DTO", () => {
      const result = LLMInfoMapper.toDto(domainObj);
      expect(result).to.have.all.keys(Object.keys(dtoObj));
      expect(result.defaultSettings).to.deep.equal(domainObj.defaultSettings);
    });
  });

  describe("toDomain", () => {
    it("should map DTO to domain correctly", () => {
      const result = LLMInfoMapper.toDomain(dtoObj);
      expect(result).to.deep.equal(domainObj);
    });

    it("should preserve all fields when mapping DTO to domain", () => {
      const result = LLMInfoMapper.toDomain(dtoObj);
      expect(result).to.have.all.keys(Object.keys(domainObj));
      expect(result.defaultSettings).to.deep.equal(dtoObj.defaultSettings);
    });
  });

  describe("round-trip mapping", () => {
    it("advertises video without extending the v1 modality enum", () => {
      const model: LLMInfo = { ...domainObj, inputModalities: ["text", "image"],
        supportsVideoInput: true, supportsAgenticVideo: true };
      const dto = LLMInfoMapper.toDto(model);
      expect(dto.inputModalities).to.deep.equal(["text", "image"]);
      expect(dto.supportsVideoInput).to.equal(true);
      expect(dto.supportsAgenticVideo).to.equal(true);
      expect(LLMInfoMapper.toDomain(dto)).to.deep.equal(model);
      expect(LLMInfoMapper.toDto(domainObj)).not.to.have.property("supportsVideoInput");
    });

    for (const value of [true, false, undefined]) {
      it(`preserves the optional native image-editing capability (${value}) through the API`, () => {
        const model = { ...domainObj, ...(value !== undefined && { supportsConversationalImageEditing: value }) };
        const dto = LLMInfoMapper.toDto(model);
        expect(dto.supportsConversationalImageEditing).to.equal(value);
        expect(LLMInfoMapper.toDomain(dto)).to.deep.equal(model);
        if (value === undefined) expect(dto).not.to.have.property('supportsConversationalImageEditing');
      });
    }

    it("should preserve all fields in both directions", () => {
      const toDto = LLMInfoMapper.toDto(domainObj);
      const toDomain = LLMInfoMapper.toDomain(toDto);
      expect(toDomain).to.deep.equal(domainObj);
    });
  });
});
