import { z } from "zod";
import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";

const builtIn = new Map([
  ["nvidia/nemotron-3.5-lightning-30b-a3b", "Nemotron 3.5 Lightning"],
  ["nvidia/nemotron-3.5-bolt-e4b", "Nemotron 3.5 Bolt"],
  ["nvidia/nemotron-3.5-super-vl-120b-a12b", "Nemotron 3.5 Super VL"],
]);

// Most hosted entries omit model_type, including embeddings and safety classifiers.
// Only these verified chat routes can be recognized from their ID alone.
const knownChat = new Map([
  ["nvidia/nemotron-3-ultra-550b-a55b", "Nemotron 3 Ultra"],
  ["nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", "Nemotron 3 Nano Omni"],
  ["minimaxai/minimax-m3.1-flash", "MiniMax M3.1 Flash"],
  ["moonshotai/kimi-k3.1-pro", "Kimi K3.1 Pro"],
  ["z-ai/glm-5.3-flash", "GLM 5.3 Flash"],
  ["mistralai/mistral-large-4-1t-a52b", "Mistral Large 4"],
  ["poolside/laguna-xs-2.1", "Laguna XS 2.1"],
  ["stepfun-ai/step-5-preview", "Step 5 Preview"],
  ["thinkingmachines/inkling-2-small", "Inkling 2 Small"],
]);
// NVIDIA Build model specifications for exact IDs (December 2026). Live limits take precedence.
const modelWindows = new Map([
  ["minimaxai/minimax-m3.1-flash", 262_144],
  ["nvidia/nemotron-3-nano-omni-30b-a3b-reasoning", 262_144],
  ["nvidia/nemotron-3-ultra-550b-a55b", 1_048_576],
  ["nvidia/nemotron-3.5-bolt-e4b", 65_536],
  ["nvidia/nemotron-3.5-lightning-30b-a3b", 1_048_576],
  ["nvidia/nemotron-3.5-super-vl-120b-a12b", 262_144],
  ["poolside/laguna-xs-2.1", 262_144],
  ["stepfun-ai/step-5-preview", 1_048_576],
  ["thinkingmachines/inkling-2-small", 1_048_576],
  ["z-ai/glm-5.3-flash", 1_048_576],
]);
const envelope = z.object({ data: z.array(z.unknown()) });
const entry = z.object({
  id: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  model_type: z.string().optional(),
  supports_tools: z.boolean().optional(),
  context_window: z.number().int().positive().optional(),
});

function modelInfo(providerModel: string, displayName: string): LLMInfo {
  return {
    id: "nvidia/" + providerModel, providerModel, displayName, provider: "Nvidia", type: "llm",
    maxContextLength: modelWindows.get(providerModel),
    supportsTools: true, defaultSettings: { maxTokens: 1024, temperature: 0.2 },
  };
}

function defaults(): Map<string, LLMInfo> {
  return new Map(Array.from(builtIn, ([id, name]) => {
    const model = modelInfo(id, name);
    return [model.id, model];
  }));
}

export class NvidiaCatalog {
  private models = defaults();
  private refreshAfter = 0;
  private loading?: Promise<void>;

  async list(): Promise<ReadonlyMap<string, LLMInfo>> {
    if (Date.now() >= this.refreshAfter) {
      this.loading ??= this.refresh().finally(() => { this.loading = undefined; });
      await this.loading;
    }

    return this.models;
  }

  private async refresh(): Promise<void> {
    try {
      const res = await fetch("https://integrate.api.nvidia.com/v1/models", {
        headers: { Accept: "application/json" }, signal: AbortSignal.timeout(5000), redirect: "error",
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error("NVIDIA catalog unavailable");
      }

      const rows = envelope.parse(await res.json()).data;
      const models = defaults();

      for (const raw of rows) {
        const parsed = entry.safeParse(raw);
        if (!parsed.success) continue;

        const row = parsed.data;
        const name = builtIn.get(row.id) ?? knownChat.get(row.id);
        const typedChat = row.model_type === "llm" || row.model_type === "vlm";
        if (row.model_type ? !typedChat : !name) continue;
        if (!name && row.supports_tools !== true) continue;

        const model = modelInfo(row.id, name ?? row.id);
        model.supportsTools = row.supports_tools ?? true;
        if (row.context_window) model.maxContextLength = row.context_window;

        models.set(model.id, model);
      }

      this.models = models;
      this.refreshAfter = Date.now() + 5 * 60_000;
    } catch {
      // Keep the last successful catalog (or the three built-ins on cold start).
      this.refreshAfter = Date.now() + 30_000;
    }
  }
}
