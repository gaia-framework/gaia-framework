import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { LLMProvider } from '../../domain/ports/ai/llm/LLMProvider.js';
import CoreTypes from './types.js';
import { SilkComputeLLMProvider } from '../ai/llm/providers/silkcompute/SilkComputeLLMProvider.js';
import { AbliterationLLMProvider } from '../ai/llm/providers/abliteration/AbliterationLLMProvider.js';
import { EmperoLLMProvider } from '../ai/llm/providers/empero/EmperoLLMProvider.js';
import { HuggingFaceLLMProvider } from '../ai/llm/providers/huggingface/HuggingFaceLLMProvider.js';
import { AlibabaLLMProvider } from '../ai/llm/providers/alibaba/AlibabaLLMProvider.js';
import { AnthropicLLMProvider } from '../ai/llm/providers/anthropic/AnthropicLLMProvider.js';
import { AzureLLMProvider } from '../ai/llm/providers/azure/AzureLLMProvider.js';
import { CerebrasLLMProvider } from '../ai/llm/providers/cerebras/CerebrasLLMProvider.js';
import { CloudflareLLMProvider } from '../ai/llm/providers/cloudflare/CloudflareLLMProvider.js';
import { CohereLLMProvider } from '../ai/llm/providers/cohere/CohereLLMProvider.js';
import { DeepSeekLLMProvider } from '../ai/llm/providers/deepseek/DeepSeekLLMProvider.js';
import { FoundryLocalLLMProvider } from '../ai/llm/providers/foundry-local/FoundryLocalLLMProvider.js';
import { GoogleLLMProvider } from '../ai/llm/providers/google/GoogleLLMProvider.js';
import { GroqLLMProvider } from '../ai/llm/providers/groq/GroqLLMProvider.js';
import { LMStudioLLMProvider } from '../ai/llm/providers/lmstudio/LMStudioLLMProvider.js';
import { MetaLLMProvider } from '../ai/llm/providers/meta/MetaLLMProvider.js';
import { MiniMaxLLMProvider } from '../ai/llm/providers/minimax/MiniMaxLLMProvider.js';
import { MistralLLMProvider } from '../ai/llm/providers/mistral/MistralLLMProvider.js';
import { NvidiaLLMProvider } from '../ai/llm/providers/nvidia/NvidiaLLMProvider.js';
import { OllamaCloudLLMProvider, OllamaLLMProvider } from '../ai/llm/providers/ollama/OllamaLLMProvider.js';
import { OpenAILLMProvider } from '../ai/llm/providers/openai/OpenAILLMProvider.js';
import { ZaiLLMProvider } from '../ai/llm/providers/zai/ZaiLLMProvider.js';
import { OpenCodeLLMProvider } from '../ai/llm/providers/opencode/OpenCodeLLMProvider.js';
import { OpenRouterLLMProvider } from '../ai/llm/providers/openrouter/OpenRouterLLMProvider.js';
import { PerplexityLLMProvider } from '../ai/llm/providers/perplexity/PerplexityLLMProvider.js';
import { RequestyLLMProvider } from '../ai/llm/providers/requesty/RequestyLLMProvider.js';
import { TogetherLLMProvider } from '../ai/llm/providers/togetherai/TogetherLLMProvider.js';
import { XAILLMProvider } from '../ai/llm/providers/xai/XAILLMProvider.js';

import { BedrockLLMProvider } from '../ai/llm/providers/bedrock/BedrockLLMProvider.js';

const builtInProviders = {
  openai: OpenAILLMProvider,
  meta: MetaLLMProvider,
  minimax: MiniMaxLLMProvider,
  anthropic: AnthropicLLMProvider,
  google: GoogleLLMProvider,
  vertex: GoogleLLMProvider,
  azure: AzureLLMProvider,
  lmstudio: LMStudioLLMProvider,
  ollama: OllamaLLMProvider,
  'ollama-cloud': OllamaCloudLLMProvider,
  zai: ZaiLLMProvider,
  opencode: OpenCodeLLMProvider,
  groq: GroqLLMProvider,
  nvidia: NvidiaLLMProvider,
  cloudflare: CloudflareLLMProvider,
  deepseek: DeepSeekLLMProvider,
  cohere: CohereLLMProvider,
  mistral: MistralLLMProvider,
  cerebras: CerebrasLLMProvider,
  amazon: BedrockLLMProvider,
  openrouter: OpenRouterLLMProvider,
  perplexity: PerplexityLLMProvider,
  requesty: RequestyLLMProvider,
  silkcompute: SilkComputeLLMProvider,
  togetherai: TogetherLLMProvider,
  xai: XAILLMProvider,
  'foundry-local': FoundryLocalLLMProvider,
  alibaba: AlibabaLLMProvider,
  abliteration: AbliterationLLMProvider,
  empero: EmperoLLMProvider,
  huggingface: HuggingFaceLLMProvider,
} as const;

export const builtInLLMProviderIds = Object.keys(builtInProviders);

export function registerBuiltInLLMProviders(container: Container, config: ConfigService): void {
  for (const [id, Provider] of Object.entries(builtInProviders)) {
    if (!config.getOptionalBoolean(`ai.llm.providers.${id}.enabled`)) continue;

    const binding = container.bind<LLMProvider>(CoreTypes.LLMProvider);
    if (Provider === GoogleLLMProvider) {
      binding.toDynamicValue(ctx => new GoogleLLMProvider(
        ctx.get(CoreTypes.ToolExecutor), ctx.get(CoreTypes.LoggerService),
        ctx.get(id === 'vertex' ? CoreTypes.VertexAIService : CoreTypes.GoogleAIService),
        ctx.get(CoreTypes.GeminiChatMessageTransformer), ctx.get(CoreTypes.GeminiChatMessageMapper),
        config, ctx.get(CoreTypes.ToolInvocationService), ctx.get(CoreTypes.RunApprovalService),
        ctx.get(CoreTypes.RunApprovalContinuationProtector, { optional: true }),
      )).inSingletonScope();
    } else {
      binding.to(Provider).inSingletonScope();
    }
  }
}
