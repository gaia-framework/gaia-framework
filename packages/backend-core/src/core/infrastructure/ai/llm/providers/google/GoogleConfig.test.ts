import { expect } from "chai";
import { getGoogleModelProfile, googleModelProfiles } from "./GoogleConfig.js";

describe("GoogleConfig", () => {
  it("limits video references separately from the total and leaves image generation independent", () => {
    for (const { info, kind } of googleModelProfiles) {
      if (kind === "text") {
        expect(info.inputLimits).to.deep.equal({
          maxAttachments: 20,
          maxImages: 3000,
          maxVideos: 10,
          maxInlineBytes: 24 * 1024 * 1024,
        });
      } else {
        expect(info.inputLimits).to.be.undefined;
      }
    }
  });

  it("exposes the selected Google conversational catalog", () => {
    expect(googleModelProfiles.map((profile) => profile.info.id)).to.deep.equal(
      [
        "google/gemini-3.8-flash",
        "google/gemini-3.7-flash",
        "google/gemini-3.6-flash",
        "google/gemini-3.5-flash",
        "google/gemini-3.5-flash-lite",
        "google/gemini-3.1-flash-lite",
        "google/gemini-3.1-pro-preview",
        "google/gemini-3-flash-preview",
        "google/gemini-4-carbon",
        "google/gemini-4-hydrogen",
        "google/gemini-4-neon",
        "google/gemini-helium",
        "google/gemini-3.1-flash-lite-image",
        "google/gemini-3.1-flash-image",
        "google/gemini-nano-banana-2.1",
        "google/gemini-nano-banana-3",
        "google/gemini-3-pro-image",
      ],
    );
    expect(
      googleModelProfiles.some(
        (profile) =>
          profile.info.id.includes("gemini-2") ||
          profile.info.id.includes("gemma"),
      ),
    ).to.equal(false);
  });

  it("keeps image models buffered and excludes custom function tools", () => {
    const images = googleModelProfiles.filter(
      (profile) => profile.kind === "image",
    );
    expect(images).to.have.length(5);
    expect(
      images.every((profile) => !profile.supportsNativeStreaming),
    ).to.equal(true);
    expect(
      images.every((profile) => !profile.supportsFunctionCalling),
    ).to.equal(true);
  });

  it("advertises agentic video only on supported chat models", () => {
    expect(googleModelProfiles.filter(p => p.info.supportsAgenticVideo).map(p => p.info.providerModel)).to.have.members([
      "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon",
      "gemini-helium",
    ]);
    expect(googleModelProfiles.every(p => (p.info.inputModalities?.includes("video") === true) === (p.kind === "text" || p.info.providerModel === "gemini-nano-banana-3"))).to.equal(true);
  });

  it("retires Argon from both native and qualified model selection", () => {
    expect(getGoogleModelProfile("gemini-4-argon")).to.be.undefined;
    expect(getGoogleModelProfile("google/gemini-4-argon")).to.be.undefined;
  });

  for (const [model, displayName, efforts] of [
    ["gemini-4-carbon", "Gemini 4 Carbon", ["low", "medium", "high"]],
    ["gemini-4-hydrogen", "Gemini 4 Hydrogen", ["low", "medium", "high", "xhigh"]],
    ["gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]],
    ["gemini-helium", "Gemini Helium", ["minimal", "low", "medium", "high", "xhigh"]],
  ] as const) {
    it(`discovers ${model} with its own reasoning levels and bounded text capabilities`, () => {
      const profile = getGoogleModelProfile(model)!;

      expect(getGoogleModelProfile(`google/${model}`)).to.equal(profile);
      expect(profile.generationPolicy).to.equal("gemini4");
      expect(profile.info).to.include({
        displayName,
        providerModel: model,
        maxContextLength: 1_048_576,
        maxOutputTokens: 65_536,
        supportsTools: true,
        supportsInstructions: true,
        supportsReasoning: true,
      });
      expect(profile.info.supportedReasoningEfforts).to.deep.equal(efforts);
      expect(profile.info.defaultSettings).to.deep.equal({ maxTokens: 32_768 });
      expect(profile.info.inputModalities).to.deep.equal(["text", "image", "video"]);
      expect(profile.info.outputModalities).to.deep.equal(["text"]);
      expect(profile.info.supportsConversationalImageEditing).to.be.undefined;
      expect(profile.supportsNativeStreaming).to.equal(true);
      expect(profile.supportsSamplingParameters).to.equal(false);
    });
  }

  it("describes Nano Banana 2.1 without advertising unsupported GAIA capabilities", () => {
    const profile = getGoogleModelProfile("google/gemini-nano-banana-2.1")!;

    expect(getGoogleModelProfile("gemini-nano-banana-2.1")).to.equal(profile);
    expect(profile.info).to.include({
      providerModel: "gemini-nano-banana-2.1",
      displayName: "Nano Banana 2.1",
      maxContextLength: 65_536,
      maxOutputTokens: 32_768,
      supportsTools: false,
      supportsConversationalImageEditing: true,
    });
    expect(profile.kind).to.equal("image");
    expect(profile.info.inputModalities).to.deep.equal(["text", "image"]);
    expect(profile.info.outputModalities).to.deep.equal(["text", "image"]);
    expect(profile.supportedThinkingLevels).to.deep.equal([
      "minimal",
      "medium",
      "high",
    ]);
    expect(profile.info.supportedReasoningEfforts).to.deep.equal([
      "minimal",
      "medium",
      "high",
    ]);
    expect(profile.supportsNativeStreaming).to.equal(false);
    expect(profile.supportsFunctionCalling).to.equal(false);
  });

  it("describes Flash 3.8 with verified limits and implemented capabilities", () => {
    const profile = googleModelProfiles.find(
      (value) => value.info.id === "google/gemini-3.8-flash",
    )!;
    expect(profile.info).to.include({
      providerModel: "gemini-3.8-flash",
      maxContextLength: 1_048_576,
      maxOutputTokens: 65_536,
      supportsTools: true,
      supportsInstructions: true,
      supportsReasoning: true,
    });
    expect(profile.info.inputModalities).to.deep.equal(["text", "image", "video"]);
    expect(profile.info.outputModalities).to.deep.equal(["text"]);
    expect(profile.supportedThinkingLevels).to.deep.equal([
      "low",
      "medium",
      "high",
    ]);
    expect(profile.supportsNativeStreaming).to.equal(true);
    expect(profile.supportsSamplingParameters).to.equal(false);
    expect(
      googleModelProfiles.some((value) => value.info.id.includes("cyber")),
    ).to.equal(false);
  });
});
