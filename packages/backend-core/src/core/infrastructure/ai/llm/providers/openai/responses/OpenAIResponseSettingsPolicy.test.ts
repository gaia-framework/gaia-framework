import { expect } from "chai";
import { openaiModelInfo, requireOpenAIModelInfo } from "../OpenAIConfig.js";
import { resolveOpenAIResponseSettings } from "./OpenAIResponseSettingsPolicy.js";
import type { ReasoningEffort } from "../../../../../../domain/models/llms/LLMSettings.js";

describe("OpenAI Responses model settings", () => {
  const efforts: ReasoningEffort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
  const astra = requireOpenAIModelInfo("openai/gpt-6-astra");

  for (const effort of efforts) {
    it(`serializes Astra ${effort} without sampling or logprobs`, () => {
      const settings = { reasoningEffort: effort, temperature: 0, topP: 0.8, top_logprobs: 3, include: ["message.output_text.logprobs"] };
      const before = structuredClone(settings);
      const actual = resolveOpenAIResponseSettings(astra, settings);
      expect(actual).to.deep.equal({
        reasoning: { summary: "detailed", effort: effort === "none" || effort === "minimal" ? "low" : effort },
      });
      expect(settings).to.deep.equal(before);
    });
  }

  it("leaves omitted Astra effort to the model default", () => {
    expect(resolveOpenAIResponseSettings(astra)).to.deep.equal({ reasoning: { summary: "detailed" } });
  });

  for (const providerModel of ["production-chat", "gpt-5.6-terra"]) {
    it(`uses Azure template identity instead of deployment name ${providerModel}`, () => {
      const model = { ...astra, id: "azure/team-astra", providerModel, baseModel: "gpt-6-astra" };
      for (const reasoningEffort of efforts) {
        expect(resolveOpenAIResponseSettings(model, { reasoningEffort, temperature: 0.7, topP: 0.9 }))
          .to.deep.equal({ reasoning: { summary: "detailed", effort: ["none", "minimal"].includes(reasoningEffort) ? "low" : reasoningEffort } });
      }
      expect(resolveOpenAIResponseSettings(model)).to.deep.equal({ reasoning: { summary: "detailed" } });
    });
  }

  const examples: Array<[string, ReasoningEffort[], ReasoningEffort[]]> = [
    ["gpt-6.1-sol", ["low", "medium", "high", "xhigh", "max"], ["none", "minimal"]],
    ["gpt-6.1-terra", ["none", "low", "medium", "high", "xhigh", "max"], ["minimal"]],
    ["gpt-6-luna", ["none", "low", "medium", "high", "xhigh", "max"], ["minimal"]],
    ["gpt-5", ["minimal", "low", "medium", "high"], ["none", "xhigh", "max"]],
    ["gpt-5-pro", ["high"], ["low", "medium", "max"]],
    ["gpt-5.1", ["none", "low", "medium", "high"], ["minimal", "xhigh", "max"]],
    ["gpt-5.1-codex", ["low", "medium", "high"], ["none", "minimal", "max"]],
    ["gpt-5.1-codex-max", ["low", "medium", "high", "xhigh"], ["none", "max"]],
    ["gpt-5.2", ["none", "low", "medium", "high", "xhigh"], ["minimal", "max"]],
    ["gpt-5.2-pro", ["medium", "high", "xhigh"], ["none", "low", "max"]],
    ["gpt-5.3-codex", ["low", "medium", "high", "xhigh"], ["none", "minimal", "max"]],
    ["gpt-5.4-mini", ["none", "low", "medium", "high", "xhigh"], ["minimal", "max"]],
    ["gpt-5.5-pro", ["medium", "high", "xhigh"], ["none", "low", "max"]],
    ["gpt-5.6-terra", ["none", "low", "medium", "high", "xhigh", "max"], ["minimal"]],
  ];
  for (const [name, allowed, rejected] of examples) {
    it(`enforces the specific ${name} capability set`, () => {
      const info = requireOpenAIModelInfo(`openai/${name}`);
      expect(info.supportedReasoningEfforts).to.deep.equal(allowed);
      for (const reasoningEffort of allowed) {
        expect(resolveOpenAIResponseSettings(info, { reasoningEffort }).reasoning?.effort).to.equal(reasoningEffort);
      }
      for (const reasoningEffort of rejected) {
        expect(() => resolveOpenAIResponseSettings(info, { reasoningEffort }))
          .to.throw(`Model openai/${name} does not support reasoning effort`);
      }
    });
  }

  it("declares every existing GPT-5 entry, including snapshots, explicitly", () => {
    for (const info of openaiModelInfo.filter(model => model.id.startsWith("openai/gpt-5"))) {
      expect(info.supportedReasoningEfforts, info.id).to.be.an("array");
      expect(info.samplingParameters, info.id).to.be.oneOf(["without_reasoning", "never"]);
    }
  });

  it("preserves zero temperature and topP only for compatible non-reasoning requests", () => {
    const info = requireOpenAIModelInfo("openai/gpt-5.6-terra");
    expect(resolveOpenAIResponseSettings(info, { reasoningEffort: "none", temperature: 0, topP: 0.8 }))
      .to.include({ temperature: 0, top_p: 0.8 });
    expect(resolveOpenAIResponseSettings(info, { reasoningEffort: "high", temperature: 0, topP: 0.8 }))
      .not.to.have.property("temperature");
  });

  it("keeps Terra sampling exclusive to explicit none reasoning", () => {
    const model = requireOpenAIModelInfo("openai/gpt-6.1-terra");
    const sampling = { temperature: 0, topP: 0.8 };

    expect(resolveOpenAIResponseSettings(model, { ...sampling, reasoningEffort: "none" }))
      .to.deep.equal({
        reasoning: { summary: "detailed", effort: "none" },
        temperature: 0,
        top_p: 0.8,
      });

    for (const effort of ["low", "medium", "high", "xhigh", "max"] as const) {
      expect(resolveOpenAIResponseSettings(model, { ...sampling, reasoningEffort: effort }))
        .to.deep.equal({ reasoning: { summary: "detailed", effort } });
    }

    expect(resolveOpenAIResponseSettings(model, sampling))
      .to.deep.equal({ reasoning: { summary: "detailed" } });
  });

  it("omits sampling and explicit effort for the Sol model default", () => {
    const model = requireOpenAIModelInfo("openai/gpt-6.1-sol");

    expect(resolveOpenAIResponseSettings(model, { temperature: 0, topP: 0.8 }))
      .to.deep.equal({ reasoning: { summary: "detailed" } });
  });

  it("preserves legacy Azure GPT-5 sampling and rejection behavior", () => {
    const model = {
      id: "azure/gpt-5.4", providerModel: "gpt-5.4", provider: "Azure",
      displayName: "GPT-5.4 (Azure)", type: "llm" as const, baseModel: "gpt-5.4",
    };
    expect(resolveOpenAIResponseSettings(model, { reasoningEffort: "none", temperature: 0, topP: 0.8 }))
      .to.deep.equal({ reasoning: { summary: "detailed", effort: "none" }, temperature: 0, top_p: 0.8 });
    expect(resolveOpenAIResponseSettings(model, { reasoningEffort: "high", temperature: 0.7 }))
      .to.deep.equal({ reasoning: { summary: "detailed", effort: "high" } });
    expect(() => resolveOpenAIResponseSettings(model, { reasoningEffort: "max" }))
      .to.throw('Model azure/gpt-5.4 does not support reasoning effort "max"');
  });

  it("does not inject reasoning into the non-reasoning Chat variant", () => {
    expect(resolveOpenAIResponseSettings(requireOpenAIModelInfo("openai/gpt-5-chat-latest"))).to.deep.equal({});
  });
});
