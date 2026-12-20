import { chatAttachmentLimits, type LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

export const GOOGLE_GEMINI4_DEFAULT_OUTPUT_TOKENS = 32_768;
export const GOOGLE_GEMINI4_MAX_OUTPUT_TOKENS = 65_536;

export type GoogleModelKind = "text" | "image";

export interface GoogleModelProfile {
  readonly info: LLMInfo;
  readonly kind: GoogleModelKind;
  readonly supportsFunctionCalling: boolean;
  readonly supportsNativeStreaming: boolean;
  readonly supportsOutputTokenLimit?: boolean;
  readonly supportsSamplingParameters?: boolean;
  readonly automaticVideoProcessing?: boolean;
  readonly generationPolicy?: "gemini4";
  readonly supportedThinkingLevels: readonly (
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
  )[];
}

function textModel(
  providerModel: string,
  displayName: string,
  options: {
    readonly thinkingLevels?: GoogleModelProfile["supportedThinkingLevels"];
    readonly supportsSamplingParameters?: boolean;
    readonly agenticVideo?: boolean;
  } = {},
): GoogleModelProfile {
  return {
    info: {
      id: `google/${providerModel}`,
      providerModel,
      displayName,
      provider: "Google",
      type: "llm",
      supportsTools: true,
      supportsInstructions: true,
      supportsReasoning: true,
      maxContextLength: 1_048_576,
      maxOutputTokens: 65_536,
      ...(options.agenticVideo && { supportsAgenticVideo: true }),
      inputModalities: ["text", "image", "video"],
      inputLimits: { ...chatAttachmentLimits, maxImages: 3000, maxVideos: 10 },
      outputModalities: ["text"],
    },
    kind: "text",
    supportsFunctionCalling: true,
    supportsNativeStreaming: true,
    supportsSamplingParameters: options.supportsSamplingParameters ?? true,
    supportedThinkingLevels: options.thinkingLevels ?? [
      "low",
      "medium",
      "high",
    ],
  };
}

function imageModel(
  providerModel: string,
  displayName: string,
  options: {
    readonly supportsVideo?: boolean;
    readonly supportsOutputTokenLimit?: boolean;
    readonly supportsSamplingParameters?: boolean;
    readonly maxContextLength: number;
    readonly maxOutputTokens: number;
    readonly thinkingLevels?: GoogleModelProfile["supportedThinkingLevels"];
  },
): GoogleModelProfile {
  return {
    info: {
      id: `google/${providerModel}`,
      providerModel,
      displayName,
      provider: "Google",
      type: "llm",
      supportsTools: false,
      supportsConversationalImageEditing: true,
      supportsInstructions: true,
      supportsReasoning: true,
      ...(options.thinkingLevels
        ? { supportedReasoningEfforts: options.thinkingLevels }
        : {}),
      maxContextLength: options.maxContextLength,
      maxOutputTokens: options.maxOutputTokens,
      inputModalities: options.supportsVideo ? ["text", "image", "video"] : ["text", "image"],
      outputModalities: ["text", "image"],
    },
    kind: "image",
    supportsSamplingParameters: options.supportsSamplingParameters,
    supportsOutputTokenLimit: options.supportsOutputTokenLimit,
    supportsFunctionCalling: false,
    supportsNativeStreaming: false,
    supportedThinkingLevels: options.thinkingLevels ?? [],
  };
}

function gemini4Model(
  providerModel: string,
  displayName: string,
  thinkingLevels: GoogleModelProfile["supportedThinkingLevels"] = ["low", "medium", "high"],
): GoogleModelProfile {
  const profile = textModel(providerModel, displayName, {
    supportsSamplingParameters: false,
    agenticVideo: true,
    thinkingLevels,
  });

  return {
    ...profile,
    generationPolicy: "gemini4",
    info: {
      ...profile.info,
      supportedReasoningEfforts: profile.supportedThinkingLevels,
      maxOutputTokens: GOOGLE_GEMINI4_MAX_OUTPUT_TOKENS,
      defaultSettings: { maxTokens: GOOGLE_GEMINI4_DEFAULT_OUTPUT_TOKENS },
    },
  };
}

export const googleModelProfiles: readonly GoogleModelProfile[] = [
  textModel("gemini-3.8-flash", "Gemini 3.8 Flash", {
    agenticVideo: true,
    supportsSamplingParameters: false,
  }),
  textModel("gemini-3.7-flash", "Gemini 3.7 Flash"),
  textModel("gemini-3.6-flash", "Gemini 3.6 Flash", {
    agenticVideo: true,
    thinkingLevels: ["minimal", "low", "medium", "high"],
  }),
  textModel("gemini-3.5-flash", "Gemini 3.5 Flash", {
    thinkingLevels: ["minimal", "low", "medium", "high"],
  }),
  textModel("gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite", {
    agenticVideo: true,
    thinkingLevels: ["minimal", "low", "medium", "high"],
  }),
  textModel("gemini-3.1-flash-lite", "Gemini 3.1 Flash Lite", {
    thinkingLevels: ["minimal", "low", "medium", "high"],
  }),
  textModel("gemini-3.1-pro-preview", "Gemini 3.1 Pro Preview"),
  textModel("gemini-3-flash-preview", "Gemini 3 Flash Preview", {
    thinkingLevels: ["minimal", "low", "medium", "high"],
  }),
  gemini4Model("gemini-4-carbon", "Gemini 4 Carbon"),
  gemini4Model("gemini-4-hydrogen", "Gemini 4 Hydrogen", ["low", "medium", "high", "xhigh"]),
  gemini4Model("gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]),
  {
    ...gemini4Model("gemini-helium", "Gemini Helium", ["minimal", "low", "medium", "high", "xhigh"]),
    automaticVideoProcessing: true,
  },
  imageModel("gemini-3.1-flash-lite-image", "Nano Banana 2 Lite", {
    maxContextLength: 65_536,
    maxOutputTokens: 65_536,
  }),
  imageModel("gemini-3.1-flash-image", "Nano Banana 2", {
    maxContextLength: 65_536,
    maxOutputTokens: 65_536,
  }),
  imageModel("gemini-nano-banana-2.1", "Nano Banana 2.1", {
    maxContextLength: 65_536,
    maxOutputTokens: 32_768,
    thinkingLevels: ["minimal", "medium", "high"],
  }),
  imageModel("gemini-nano-banana-3", "Nano Banana 3", {
    maxContextLength: 131_072,
    maxOutputTokens: 65_536,
    thinkingLevels: ["minimal", "medium", "high"],
    supportsSamplingParameters: false,
    supportsVideo: true,
    supportsOutputTokenLimit: false,
  }),
  imageModel("gemini-3-pro-image", "Nano Banana Pro", {
    maxContextLength: 131_072,
    maxOutputTokens: 32_768,
  }),
];

export const googleModelInfo: LLMInfo[] = googleModelProfiles.map(
  (profile) => profile.info,
);

export function getGoogleModelProfile(
  model: string,
): GoogleModelProfile | undefined {
  return googleModelProfiles.find(
    (profile) =>
      profile.info.id === model || profile.info.providerModel === model,
  );
}
