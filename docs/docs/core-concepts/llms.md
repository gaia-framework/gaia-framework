# LLMs

## Overview

Provider adapters expose language models through GAIA's shared chat and assistant APIs. Enable each provider and supply its credentials on the backend.

<details>
<summary><strong>On this page</strong></summary>

- [Hosted and local model selection](#hosted-and-local-model-selection)
- [Abliteration AI](#abliteration-ai)
- [Amazon Bedrock](#amazon-bedrock)
- [NVIDIA hosted chat](#nvidia-hosted-chat)
- [Empero](#empero)
- [Hugging Face Inference Providers](#hugging-face-inference-providers)
- [MiniMax](#minimax)
- [Requesty](#requesty) and [Requesty images](#requesty-images)
- [Perplexity](#perplexity)
- [Silk Compute](#silk-compute)
- [Together AI](#together-ai)
- [OpenCode](#opencode)
- [Z.ai](#zai)
- [Tool calling on Cohere and Cloudflare](#tool-calling-on-cohere-and-cloudflare)
- [Retired GitHub Models service](#retired-github-models-service)
- [OpenAI GPT-6 models and reasoning settings](#openai-gpt-6-models-and-reasoning-settings)
- [Google Gemini](#google-gemini)
- [Azure Foundry deployments](#azure-foundry-deployments) and [Azure OpenAI streaming](#azure-openai-streaming)
- [Anthropic messages and tools](#anthropic-messages-and-tools)
  - [Claude Opus 5.6 and Sonnet 5.6](#claude-opus-56-and-sonnet-56)
- [Chat Completions provider contract](#chat-completions-provider-contract)
- [OpenAI Responses tool contract](#openai-responses-tool-contract)
- [Output budgets](#output-budgets) and [context metadata](#context-metadata)
- [Ollama Cloud](#ollama-cloud)
- [Local models](#local-models), including [Ollama](#ollama) and [LM Studio](#lm-studio)
- [Adding a new LLM provider](#adding-a-new-llm-provider)
- [Deploying models through Azure Foundry](#deploying-models-through-azure-foundry)

</details>

<details>
<summary><strong>Available LLM Providers</strong></summary>

- [Abliteration AI](#abliteration-ai)
- [Alibaba Cloud Model Studio](../using-gaia/alibaba-model-studio.md)
- [Amazon Bedrock](#amazon-bedrock)
- [Anthropic](#anthropic-messages-and-tools)
- [Azure Foundry](#azure-foundry-deployments)
- Cerebras
- Cloudflare
- Cohere
- DeepSeek
- [Empero](#empero)
- Foundry Local
- [Google Gemini](#google-gemini) and [Vertex AI](../using-gaia/google-vertex-ai.md)
- Groq
- [Hugging Face Inference Providers](#hugging-face-inference-providers)
- [LM Studio](#lm-studio)
- Meta ([Muse Spark configuration and capabilities](../using-gaia/meta-providers.md))
- [MiniMax](#minimax)
- Mistral
- [NVIDIA](#nvidia-hosted-chat)
- [Ollama](#ollama)
- [Ollama Cloud](#ollama-cloud)
- [OpenAI](#openai-gpt-6-models-and-reasoning-settings)
- [OpenCode](#opencode)
- [Z.ai](#zai)
- OpenRouter
- [Perplexity](#perplexity)
- [Requesty](#requesty)
- [Silk Compute](#silk-compute)
- [Together AI](#together-ai)
- xAI

</details>

## Hosted and local model selection

Enable the provider in the backend configuration, then select an enabled model from `GET /api/v1/models?type=llm`. For local inference, [choose a model server address the backend can reach](#local-models).

The backend queries only the requested model category. Chat providers list their models in parallel. If a provider fails or takes longer than 15 seconds, GAIA logs a warning with its provider ID and returns the other providers’ models in their usual order. A listing can be empty if no provider returns a model. The next request retries discovery. This deadline applies to catalog discovery only.

In the React app, open **Chat settings** and select **Adjustable reasoning only** to find models with effort controls. Different providers can offer different controls for the same model. If a saved Bedrock route is unavailable, use **Refresh models** to check again or choose another model.

The following routes are available in the bundled catalog.

| Provider | Credential or endpoint | Available models |
| --- | --- | --- |
| Abliteration AI | `ABLITERATION_AI_API_KEY` | [Arlen-1, Abliterated Model, Large v2, and Large Flash](#abliteration-ai) through the Responses API |
| Cerebras | `CEREBRAS_API_KEY` | Qwen 3.8 27B and GPT-OSS 120B |
| MiniMax | `MINIMAX_API_KEY` | [MiniMax models through the Responses API](../using-gaia/minimax.md#chat) |
| Mistral | `MISTRALAI_API_KEY` | Mistral Small, Mistral Large and Ministral 8B, using the provider's `-latest` aliases |
| Amazon Bedrock | `AWS_BEARER_TOKEN_BEDROCK` | Regional on-demand chat models and system inference profiles through Converse |
| Alibaba Cloud | `ALIBABA_CLOUD_API_KEY`, `ALIBABA_CLOUD_API_URL` | Enable the workspace-scoped [Qwen Responses provider](../using-gaia/alibaba-model-studio.md). |
| Empero | `EMPERO_API_KEY` | [Discover available chat models](#empero), including Otter Alpha, with tools and image inputs where advertised. |
| Hugging Face | `HF_TOKEN` | [Live, provider-pinned Responses routes](#hugging-face-inference-providers), with function tools and image inputs where advertised. |
| NVIDIA | `NVIDIA_API_KEY` | Set `NVIDIA_LLM_PROVIDER_ENABLED=true` to discover supported hosted chat models from the [NVIDIA catalog](https://integrate.api.nvidia.com/v1/models). Select a model by its `nvidia/<vendor>/<model>` ID. Lightning, Bolt and Super VL also remain available during catalog outages. |
| Ollama Cloud | `OLLAMA_API_KEY` | Chat models in Ollama's hosted catalog, discovered at runtime |
| OpenCode | `OPENCODE_API_KEY` | Paid chat models available to the key's OpenCode Console workspace |
| Silk Compute | `SILK_COMPUTE_API_KEY` | [Live catalog](#silk-compute) through the Responses API |
| Z.ai | `Z_AI_API_KEY` | [GLM 5.4](#zai) through Z.ai Chat Completions |
| Perplexity | `PERPLEXITY_API_KEY` | Agent API models discovered through the Responses-compatible endpoint, with optional cited web search |
| Together AI | `TOGETHERAI_API_KEY` | GLM 5.2, GLM 5.3, GLM 5.3 Flash, DeepSeek V4.1 Flash and Kimi K3.1 Pro through the serverless Responses API |
| OpenRouter | `OPENROUTER_API_KEY` | `openrouter/free` selects an available free model. `openrouter/nvidia/nemotron-3.5-lightning:free` selects Lightning explicitly. Free routes are subject to provider availability and rate limits. |
| Foundry Local | `FOUNDRY_LOCAL_ENDPOINT` | Start the Foundry Local web service, set its base URL (for example, `http://127.0.0.1:5272`), and load a model. GAIA offers the loaded model using the ID returned by that runtime. |

For a local model with verified calculator approvals, select Qwen 2.5 14B Instruct (`foundry-local/qwen2.5-14b-instruct-generic-cpu:4`). On Windows CPU with Foundry Local SDK 2.5.0, GAIA recovered pending approvals after a backend restart. Approving executed the calculator once and returned the result. Declining skipped execution and produced a final acknowledgement.

Test both decisions on the model and runtime you plan to deploy. Qwen 2.5 0.5B and Phi-4 Mini generated text in the same environment, but neither reliably completed both tool decisions.

Lambda announced the wind-down of its hosted inference API, and the shared endpoint GAIA used no longer resolves. GAIA no longer registers its Lambda Labs adapter. Older configuration files with a Lambda Labs entry still load. Before upgrading, resolve any pending approvals on models being removed while their upstream routes are still available. If a chat, Assistant or backend default references a retired route, select an available model explicitly. [Lambda inference](https://lambda.com/inference)

## Amazon Bedrock

Bedrock chat is off by default. With the bundled backend configuration, add these lines to `apps/backend/.env` when running from source, or to the install directory's `backend.env` when using self-hosted Compose. Replace the placeholder with a Bedrock API key and choose a region where your account can invoke the model. The bundled region is US East (Ohio).

```dotenv
BEDROCK_PROVIDER_ENABLED=true
BEDROCK_REGION=us-east-2
AWS_BEARER_TOKEN_BEDROCK=replace-with-your-bedrock-api-key
```

If you prefer a local YAML override, put the following in `apps/backend/config.local.yaml` for a source checkout. In a custom backend, put it in the configuration directory your app loads. This example sets the switch and region directly, so only the key needs to come from the backend environment.

```yaml
ai:
  llm:
    providers:
      amazon:
        enabled: true
        region: us-east-2
        apiKey: ${AWS_BEARER_TOKEN_BEDROCK:-""}
```

Restart the backend after saving, or recreate its container to pick up a changed env file. In the React chat composer, open **Chat settings** and select a model under **Amazon Bedrock**. GAIA discovers the model IDs for you. The frontend needs no AWS credentials. Amazon Polly speech uses its own settings. See [backend configuration](./config.md) for file loading order.

If Bedrock disappears from the list, check the backend log for a catalog warning with provider ID `amazon`. AWS can return HTTP 403 for both authentication failures and permission denials. For `provider_authentication_failed`, verify the active backend’s `AWS_BEARER_TOKEN_BEDROCK` and replace an expired or invalid key. For `provider_access_denied`, check the regional discovery permissions below. Keep credentials out of client configuration and logs.

GAIA reads the regional foundation model catalog and system inference profiles. Select the exact route you intend to use. For example, `amazon/us.amazon.ergo-1.0` routes within the US. A `global.` inference profile can route outside that geography. Each route uses Bedrock Converse for chat and ConverseStream for streamed replies. Catalog visibility alone does not grant inference access. Model availability depends on region, account eligibility, provider agreements, quotas and IAM permissions.

For Claude, choose a listed route such as `amazon/us.anthropic.claude-opus-5-5`. The picker includes active text models that support both Converse operations. It excludes embeddings and models that need a different inference API. GAIA offers function tools on supported Amazon and Claude families. Other compatible models currently provide chat.

The key needs `bedrock:ListFoundationModels` and `bedrock:ListInferenceProfiles` for discovery, plus `bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` for the chosen routes. For cross-region inference, authorize the selected profile and its destination foundation models. Operators can complete Anthropic's first-use requirements and Marketplace agreements separately from the runtime key. [Bedrock API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html) · [Model discovery](https://docs.aws.amazon.com/bedrock/latest/userguide/models-get-info.html) · [API compatibility](https://docs.aws.amazon.com/bedrock/latest/userguide/models-api-compatibility.html)

## NVIDIA hosted chat

GAIA reads the hosted model catalog every five minutes while NVIDIA is in use. An entry with chat model metadata (`llm` or `vlm`) and declared tool support can appear automatically. For entries that omit capability metadata, GAIA recognizes known chat model IDs. The picker excludes unrelated endpoints such as embeddings and classifiers. If a refresh fails, GAIA keeps the previous list and retries after 30 seconds.

For example, use `nvidia/minimaxai/minimax-m3.1-flash` for MiniMax M3.1 Flash or `nvidia/nvidia/nemotron-3-ultra-550b-a55b` for Nemotron 3 Ultra. The first segment selects GAIA's provider. The remaining segments are the exact model ID sent to NVIDIA.

## Abliteration AI

Set `ABLITERATION_AI_LLM_PROVIDER_ENABLED=true` and `ABLITERATION_AI_API_KEY` to your project key on the backend, then restart GAIA. `ABLITERATION_AI_API_URL` defaults to `https://api.abliteration.ai/v1`.

GAIA reads the project catalog and offers the supported models that are ready and accessible to your key. Select a model in the chat picker or use its ID in the API.

| Model | GAIA ID | Input |
| --- | --- | --- |
| Arlen-1 | `abliteration/arlen-1` | Text and images |
| Abliterated Model | `abliteration/abliterated-model` | Text and images |
| Abliterated Large v2 | `abliteration/abliterated-model-large-v2` | Text |
| Abliterated Large Flash | `abliteration/abliterated-model-large-flash` | Text and images |

[Arlen-1](https://docs.abliteration.ai/models) requires a Global project key. Its 1,048,576-token context is shared between input and output. GAIA reads the output limit from your project catalog. Choose `none`, `low`, `high` (the provider default), or `max` for reasoning effort.

All supported models use the stateless Responses API for chat and streaming. GAIA runs function tools and handles approvals. Reasoning effort is model-specific. Large v2 always reasons, and the base model supports up to `xhigh`. [OpenAI compatibility](https://docs.abliteration.ai/api/openai-compatibility) · [Reasoning effort](https://docs.abliteration.ai/capabilities/thinking)

## Empero

Set `EMPERO_API_KEY` and `EMPERO_LLM_PROVIDER_ENABLED=true` on the backend. The default `EMPERO_API_URL` is `https://api.empero.org/v1`. GAIA discovers chat models from `GET /models` and calls the stateless Responses API with the conversation history. Streaming and GAIA function tools work through the same endpoint.

Select an Empero model in the chat picker. Native routes keep IDs such as `empero/otter-alpha`. Other publishers keep their namespace, for example `empero/thinkingmachines/inkling-2-mini`. Image inputs and tools are offered according to the live catalog. Text-to-speech has its own enable flag. See [Speech](../using-gaia/speech.mdx#text-to-speech) and the [Empero API documentation](https://api.empero.org/docs).

## Hugging Face Inference Providers

Create a fine-grained Hugging Face token with **Make calls to Inference Providers** and set `HF_TOKEN` and `HUGGINGFACE_LLM_PROVIDER_ENABLED=true` on the backend. Select a model and its serving provider in the chat picker. The account needs inference credits for paid routes.

GAIA discovers live text-output routes from the router's `GET /v1/models` catalog. An ID such as `huggingface/together/owner/model` selects the Hugging Face repository `owner/model` served by Together. GAIA sends `owner/model:together` to `POST /v1/responses` for both streaming and buffered chat. Use a current ID from your picker. Availability and context limits can differ between providers serving the same model.

GAIA offers function tools on routes that advertise tool support and forwards image inputs on vision models. GAIA owns the conversation history and tool approvals. [Hugging Face Responses API (beta)](https://huggingface.co/docs/inference-providers/guides/responses-api) · [Model catalog](https://huggingface.co/inference/models)

## MiniMax

Set `MINIMAX_LLM_PROVIDER_ENABLED=true` and `MINIMAX_API_KEY` on the backend. Select **MiniMax** in the model picker, or use an ID such as `minimax/MiniMax-M4` in an SDK request. GAIA discovers the models available to your key and offers the ones it supports through the Responses API. Images, video, and speech have their own enable flags. [MiniMax setup and supported models](../using-gaia/minimax.md)

## Requesty

Enable `REQUESTY_LLM_PROVIDER_ENABLED=true` and set `REQUESTY_API_KEY` on the backend. The default `REQUESTY_API_URL` is `https://router.requesty.ai/v1`. For EU routing use `https://router.eu.requesty.ai/v1`. Restart the backend and select a Requesty route in the model picker.

GAIA reads the authenticated provider and managed catalogs and caches them for five minutes. The GAIA ID starts with `requesty/`; everything after that prefix is the exact upstream route. For example, `requesty/ergo-1.0` selects a managed route, `requesty/bedrock/ergo-1.0@us-east-2` selects a regional Bedrock route, and `requesty/google/gemma-4-31b-it` selects a Google route. Availability and pricing depend on your Requesty account.

All inference uses `POST /responses`. The catalogs describe text, vision and tool capabilities but do not identify Responses compatibility. GAIA lists routes verified with Responses that are also present in your current catalog. To add another route you have tested with Responses, set its exact catalog ID in your backend override:

```yaml
ai:
  llm:
    providers:
      requesty:
        additionalResponsesModels:
          - vendor/your-tested-route
```

Discovery never sends a billable prompt. Check the [Requesty model library](https://www.requesty.ai/models) for available routes and the [Responses API specification](https://docs.requesty.ai/api-reference/requesty_inference-openapi.json) for the request format.

### Requesty images

Enable `REQUESTY_IMAGES_PROVIDER_ENABLED=true` to enable image generation and editing. The image provider uses the same backend key and regional URL as Requesty chat. Enable `IMAGE_GENERATION_TOOL_ENABLED=true` for chat generation. For **Use for edit**, enable object storage, `IMAGE_EDITING_ENABLED=true`, and `IMAGE_EDITING_TOOL_ENABLED=true`. Set `IMAGE_GENERATION_DEFAULT_MODEL` or `IMAGE_EDITING_DEFAULT_MODEL` to the qualified model ID to use it by default.

Prefix each route below with `requesty/` when selecting a GAIA model.

| Requesty route | Generation and whole-image edits |
| --- | --- |
| `openai/gpt-image-2` | GPT Image 2 quality, format and size controls |
| `azure/openai/gpt-image-1`, `azure/openai/gpt-image-1.5`, `azure/openai/gpt-image-2` | Single PNG, automatic size or 1024 × 1024 |
| `azure/mai-image-2.5` | Single PNG, automatic size or 1024 × 1024 |
| `openai/gpt-image-2.5-flare`, `openai/gpt-image-2.5-sunburst` | Single PNG, automatic size or 1024 × 1024 |
| `vertex/google/gemini-2.5-flash-image`, `vertex/google/gemini-3.1-flash-image`, `vertex/gemini-3.1-flash-image@eu` | Gemini Flash Image through Vertex, including the EU route for 3.1. Single PNG, automatic size or 1024 × 1024 |

For **Select area**, choose an editor listed in the painted-selection menu. The Azure, Flare, Sunburst and Gemini Flash routes in this table support whole-image edits only.

The provider sends generation and edit requests to [Requesty's Images API](https://docs.requesty.ai/features/image-generation). After generating an image in chat, choose **Use for edit** and describe the change. If Requesty is not the default editor, include `requesty/openai/gpt-image-2` in your request.

## Perplexity

Set `PERPLEXITY_API_KEY` on the backend and `PERPLEXITY_LLM_PROVIDER_ENABLED=true` to populate the model picker from `GET /v1/models`. A GAIA model ID such as `perplexity/anthropic/claude-haiku-5-5` sends `anthropic/claude-haiku-5-5` to the Agent API. Chat uses the OpenAI Responses client. All discovered routes are available for text chat. The expanded model catalog reports verified GAIA function calling in `supportsTools` and provider-hosted tools in `supportedHostedTools`. Newly discovered routes start with text chat until each capability is verified. Agent inference requires purchased API credits. The catalog can be available before inference is enabled. [Agent API](https://docs.perplexity.ai/docs/agent-api/openai-compatibility) · [Model discovery](https://docs.perplexity.ai/api-reference/models-get)

To ground a response, select **perplexity_web_search** on a Perplexity model that lists it in `supportedHostedTools`. Referenced results appear as source links in the answer. Ordinary chat does not enable hosted search. GAIA replays conversation history and handles approvals for its own functions.

For ranked results with any tool-capable provider, enable `PERPLEXITY_TOOL_ENABLED=true` and select **perplexity_search**. It takes a query and an optional `max_results` from 1 to 10 (default 5). It returns titles, URLs, excerpts and available dates. For approval before sending a search query, configure `toolApprovals.functions.perplexity_search.mode: always` and use the standalone tool. GAIA suppresses hosted search under that policy. [Search API](https://docs.perplexity.ai/docs/search/overview)

Pass `search_domain_filter` to limit results to domains, subdomains, paths or top-level domains. Prefix a rule with `-` to exclude matching sources. Pass `search_recency_filter` to search within the last `hour`, `day`, `week`, `month` or `year`. For example, these arguments search the RFC Editor for recent publications. [Domain filters](https://docs.perplexity.ai/docs/search/filters/domain-filter) · [Time filters](https://docs.perplexity.ai/docs/search/filters/date-time-filters)

```json
{
  "query": "recent RFC publications",
  "search_domain_filter": ["rfc-editor.org"],
  "search_recency_filter": "month"
}
```

Both features are disabled by default and can be enabled independently. `PERPLEXITY_API_URL` defaults to `https://api.perplexity.ai`. Set it only for a trusted HTTPS endpoint that may receive the API key.

## Silk Compute

Set these variables on the backend and restart it. Use the API root for the base URL.

```dotenv
SILK_COMPUTE_LLM_PROVIDER_ENABLED=true
SILK_COMPUTE_API_KEY=your-project-key
SILK_COMPUTE_API_URL=https://api.silkcompute.com
```

Choose **Silk Compute** in the chat model picker or specify an ID such as `silkcompute/glm-5.4-uncensored`. GAIA refreshes the [model list](https://silkcompute.com/docs/models) on demand every five minutes. It reads each model's context window, output limit and [reasoning levels](https://silkcompute.com/docs/reasoning) from the catalog. Reasoning counts toward the output budget.

GAIA sends conversation history to the [stateless Responses API](https://silkcompute.com/docs/anthropic-and-responses) with `store: false`. Both buffered and streaming chat support GAIA function tools and approvals. Silk does not provide hosted tools or stored response IDs.

The catalog omits input modalities. GAIA enables images for the verified Kimi K3.1 Pro variants, DeepSeek V4.1 Flash 1214 Uncensored, GLM-5.3 Flash Uncensored, GLM-5.4 Uncensored, Hy4 Uncensored and Qwen4 35B A3B Uncensored. Other routes default to text. Video is disabled because Silk drops video on Responses and still bills the request.

## Together AI

Set `TOGETHERAI_API_KEY` and `TOGETHERAI_LLM_PROVIDER_ENABLED=true` on the backend. GAIA checks the live catalog for the five serverless models Together documents for its Responses API. For example, select `togetherai/zai-org/GLM-5.3-Flash` in the model picker. The ID after `togetherai/` is the case-sensitive model ID at Together. GAIA sends conversation history with each request and runs its own function tools. [Together AI Responses API](https://docs.together.ai/docs/inference/responses-api)

Enable image generation with `TOGETHERAI_IMAGES_PROVIDER_ENABLED=true`. FLUX.2 Dev and FLUX.1 Kontext Pro use Together's model-specific size controls. The Together organization must permit passthrough where its models require it. [Together AI image generation](https://docs.together.ai/docs/inference/images/overview)

Enable video separately with `TOGETHERAI_VIDEOS_PROVIDER_ENABLED=true`. Select `togetherai/ByteDance/Seedance-1.0-lite` for a five-second text-to-video clip. The provider may keep processing a submitted job after GAIA stops waiting. [Together AI video generation](https://docs.together.ai/docs/inference/videos/overview)

Set `TOGETHERAI_SPEECH_PROVIDER_ENABLED=true` for Whisper Large v3 file transcription and Kokoro WAV speech synthesis. Select Together AI for the specific speech operation. [Transcription](https://docs.together.ai/docs/inference/transcription/overview) · [Speech synthesis](https://docs.together.ai/docs/inference/text-to-speech/overview)

## OpenCode

To use OpenCode as a model gateway, create a personal or service-account API key in the workspace that will pay for requests. A restricted key needs **Models › Request** to list and call the workspace’s models. Set the following variables on the GAIA backend (in `apps/backend/.env` for the stock app), then restart it. [OpenCode API key permissions](https://opencode.ai/docs/console/api/#permissions)

```dotenv
OPENCODE_LLM_PROVIDER_ENABLED=true
OPENCODE_API_KEY=your-workspace-api-key
```

In a chat, open the model picker, select **OpenCode**, and choose a model. For example, `opencode/deepseek/deepseek-v4.1-flash` sends the upstream ID `deepseek-v4.1-flash` to OpenCode. GAIA keeps the entire upstream route after the vendor prefix, even when the route itself contains a vendor name. Use the exact ID from `GET /api/v1/models?type=llm` when configuring an assistant or calling the GAIA API.

GAIA lists paid text-chat models from the workspace's authenticated OpenCode Models catalog. OpenCode reserves its free chat tier for its own client. Go subscriptions and custom provider connections have separate endpoints. GAIA sends requests through the OpenAI Chat Completions endpoint. OpenCode translates them for text models whose native API is Anthropic Messages, Gemini, or OpenAI Responses. [Model catalog](https://opencode.ai/docs/console/api/models/) · [Model endpoints and translation](https://opencode.ai/docs/console/models/#endpoints) · [Inference and billing](https://opencode.ai/docs/console/api/inference/)

Tool calls, reasoning settings, and image input depend on the selected model. GAIA can request a strict JSON schema when the model advertises structured output. For a task that only needs a JSON object, such as citation review, GAIA can also ask the model for JSON in the prompt and validate the returned object before using it.

GAIA uses the smaller of the catalog's context and input limits when both are present.
It reserves the route's output limit when it fits. See [Output budgets](#output-budgets) for
the fallback used when the route offers almost the entire window for output.

To test tool calling with your own key, run the following from the repository root. It makes billed requests, tests both buffered and streamed tool calls, and sends a small PNG when the selected model supports vision. Set `OPENCODE_LIVE_TEST_MODEL` to use a different tool-capable OpenCode route.

```sh
yarn workspace @gaia-framework/backend-core test:local-llm-providers --opencode
```

## Z.ai {#zai}

To use [GLM 5.4](https://docs.z.ai/guides/llm/glm-5.4), set these variables on the backend and restart it.

```dotenv
Z_AI_LLM_PROVIDER_ENABLED=true
Z_AI_API_KEY=your-zai-key
Z_AI_API_URL=https://api.z.ai/api/paas/v4
```

Select **GLM 5.4 (Z.ai)** in the model picker or use `zai/glm-5.4` in a run. The URL is optional and defaults to the public API base shown above. GAIA appends `/chat/completions`. The provider is disabled by default and has its own credentials, timeout (`Z_AI_REQUEST_TIMEOUT_MS`, default 180000) and retry limit (`Z_AI_MAXIMUM_RETRIES`, default 1).

- Reasoning is always on. Set effort to `low`, `high` or `max` (default). GLM 5.4 has a 1M context window and up to 128K output tokens.
- GAIA supports streaming, function calls with approvals and JSON object output. Strict JSON Schema output is unavailable. GAIA preserves reasoning during tool continuations.
- Attach JPEG or PNG images under 5 MiB each and up to 6000 pixels per side, or MP4 clips within GAIA's inline upload budget. GAIA sends the uploaded media inline to Z.ai. For documents, use GAIA's page selection. Standalone audio is unavailable.

To verify your setup, run the following from the repository root. This makes billed requests with a test function, a green square and a JSON prompt. Optionally set `Z_AI_LIVE_TEST_VIDEO` to the absolute path of a synthetic MP4 showing a red screen followed by a blue screen to include video. The test sends that clip to Z.ai.

```sh
yarn workspace @gaia-framework/backend-core test:local-llm-providers --zai
```

## Tool calling on Cohere and Cloudflare

GAIA sends tool-bearing Runs through each provider's Chat Completions compatibility endpoint. The server handles approval, rejection and restart recovery. GAIA offers Command A+ as `cohere/command-a-plus-05-2026`. Select it for new Runs and update saved model defaults that still reference Command A, R or R+. Resolve pending approvals on their original model before upgrading. [Cohere Command A+](https://docs.cohere.com/docs/command-a-plus)

On Cloudflare, these GAIA routes support tool approvals.

- `cloudflare/@cf/meta/llama-3.1-8b-instruct-fast`
- `cloudflare/@cf/meta/llama-3.3-70b-instruct-fp8-fast`
- `cloudflare/@cf/openai/gpt-oss-20b`

Other existing Cloudflare catalog entries retain their text-only route. A selected tool requires a model that accepts function schemas and a matching tool result on a subsequent request. [Cohere compatibility API](https://docs.cohere.com/docs/compatibility-api) · [Cloudflare compatible endpoints](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/)

## Retired GitHub Models service

[GitHub retired GitHub Models on July 30, 2026](https://docs.github.com/en/github-models),
including its catalog and inference API. GAIA no longer includes a GitHub Models
provider or its configuration defaults. Old `ai.llm.providers.github` settings,
`GITHUB_LLM_PROVIDER_ENABLED`, and the model-specific `GITHUB_PAT` are unused and
can be removed from operator configuration. Saved chats and assistants are retained;
GitHub model selections fail as an unavailable provider rather than being rewritten
or redirected. Select an available model explicitly before continuing those chats.
GitHub repository integrations and GitHub Copilot are separate and unaffected.

<a id="openai-gpt-6-astra-and-reasoning-settings"></a>

## OpenAI GPT-6 models and reasoning settings

`openai/gpt-6.2-sol` is the default for new backend conversations, the frontend
fallback, and CLI conversations. Enable the OpenAI provider and supply
`OPENAI_API_KEY`. Operators can set `DEFAULT_MODEL` for the backend. Saved chat
and Assistant model choices still apply. Recap generation, realtime vision, and
code review use their own configurable defaults.

The model catalog exposes optional `supportedReasoningEfforts`. Chat shows a selector
beside the model picker only when that list is nonempty. Explicit choices are stored
per model in browser preferences; compatible conversation settings remain effective
until overridden. **Model default** sends settings without an explicit effort.
Changing models never carries an incompatible browser preference forward.

| Model family (catalog snapshots share their family policy) | Allowed reasoning efforts |
| --- | --- |
| GPT-6.3 Astra, GPT-6.2 Astra and Sol | low, medium, high, xhigh, max |
| GPT-6 Astra | low, medium, high, xhigh, max |
| GPT-6.1 Sol | low, medium, high, xhigh, max |
| GPT-6.1 Terra | none, low, medium, high, xhigh, max |
| GPT-6 Sol, GPT-6 Luna | none, low, medium, high, xhigh, max |
| GPT-5, mini, nano | minimal, low, medium, high |
| GPT-5 Pro | high |
| GPT-5.1 | none, low, medium, high |
| GPT-5.1 Codex | low, medium, high |
| GPT-5.1 Codex Max; GPT-5.2/5.3 Codex | low, medium, high, xhigh |
| GPT-5.2, GPT-5.4/mini/nano, GPT-5.5 | none, low, medium, high, xhigh |
| GPT-5.2 Pro, GPT-5.5 Pro | medium, high, xhigh |
| GPT-5.6, Sol, Terra, Luna | none, low, medium, high, xhigh, max |
| GPT-5 Chat Latest and retained audio/transcription entries | no explicit reasoning |
| Claude Fable 5/5.1/5.2, Opus 4.7/4.8/5/5.5/5.6, Sonnet 5/5.5/5.6, Haiku 5.5 | low, medium, high, xhigh, max |
| Claude Opus 4.6, Sonnet 4.6 | low, medium, high, max |
| Claude Haiku 4.5 | no explicit reasoning effort |

Claude efforts apply to direct Anthropic models and to Azure Foundry deployments, where the
deployment's template selects the policy rather than its deployment name. GAIA rejects an explicit
effort missing from the list a Claude model publishes and never maps one provider's level onto another.
Haiku 4.5 publishes no list, so it shows no selector, and an effort sent to it through the API is accepted
but not forwarded.

The original GPT-6 Astra maps legacy `none` and `minimal` to `low`. An omitted effort stays
unspecified. Its wire requests never include `temperature`, `top_p`,
`top_logprobs`, or logprob inclusion requests, even when incoming settings contain
them. Other unsupported explicit efforts fail before the upstream call with the
model and allowed values; no model substitution occurs. GPT-5 sampling behavior is
preserved, including Terra's `none` with temperature/top-p. The shared union does
not grant new reasoning capabilities to other providers.

### GPT-6.3 Astra

Select `openai/gpt-6.3-astra` with the existing OpenAI API key. It accepts
text, images, audio and MP4 video and replies in text. Reasoning levels are
`low`, `medium`, `high`, `xhigh` and `max`. Leave effort unset for the model
default. Temperature and top-p are omitted.

Attach WAV, MP3, M4A, Ogg or audio-only WebM, or record directly in the
chat composer. Opt into **Fast mode** in model settings to request faster
processing at a higher price. The request uses the OpenAI Fast service tier.
Standard processing remains the default.

#### Private uploads and resume

GAIA allows up to 20 attachments per Astra message, including saved references.
Inline files share a 24 MiB encoded request budget (about 18 MiB before base64).
With `inputLimits.uploadPartBytes` in the expanded catalog, updated clients
transfer recordings separately. GAIA saves the original to the user's private
Media Library. Messages contain only the GAIA media ID. A cancelled or failed
run can leave a completed upload in the library.

1. Split the original into consecutive chunks of `uploadPartBytes` (8 MiB).
   POST the name, MIME type, byte count and lowercase SHA-256 hashes of each
   chunk to `/api/v1/media/uploads`. The last chunk can be shorter.
2. PUT only the zero-based `missingParts` as raw `application/octet-stream`
   to `/api/v1/media/uploads/{uploadId}/parts/{index}`. After interruption,
   reselect the same file and retry. The same manifest resumes the upload
   for the signed-in account. Transfers run in the foreground.
3. POST `/api/v1/media/uploads/{uploadId}/complete`. GAIA verifies the bytes
   and media tracks and returns the saved media item. Submit its ID on the run.

Allow 8 MiB PUT requests through the proxy. Use a private, writable staging
directory on a shared filesystem for multiple API nodes. Set
`BLOB_STORAGE_UPLOAD_STAGING_DIRECTORY` to the same mount on every node.
The default uses the host temporary directory. Reserve space for parts and
assembly, the stored original and worker scratch space. A user can have eight
unfinished uploads. GAIA reclaims inactive sessions older than 24 hours on
subsequent uploads.

#### Audio review

A single new recording offers **Full recording** and **Time range**. The
selection applies only to this turn. The worker validates the decoded duration
and audio tracks before sending audio inline to Astra. GAIA clips a selected
range before sending it and asks for times on the original timeline.
Recordings exceeding the segment budget use separate audio requests, then a
final response combines their time-coded notes. These additional requests
increase latency and may increase cost. For precise quotations, select a
short range. Earlier recordings that exceed the available audio budget are
represented by a note. Reattach a recording to request another range.

The defaults are 256 MiB per audio file, two hours of source audio on a turn,
two minutes of chat recording and 15 minutes per analysis segment. Use
`BLOB_STORAGE_MAX_AUDIO_UPLOAD_BYTES`, `BLOB_STORAGE_MAX_AUDIO_DURATION_SECONDS`,
`BLOB_STORAGE_MAX_AUDIO_RECORDING_SECONDS` and `OPENAI_AUDIO_SEGMENT_SECONDS`
to change them. OpenAI accepts at most 20 minutes per individual audio input,
50 MiB per inline data URL and 64 MiB of decoded audio per request, including
video soundtrack excerpts. If the combined request exceeds that budget, use
a shorter range or a fresh chat.

#### Video processing and retention

In `apps/backend/config.yaml`, the default is `allowedExecutionModes: [client]`.
Enable both options with the following configuration.

```yaml
ai:
  llm:
    providers:
      openai:
        audioSegmentSeconds: 900
        videoUnderstanding:
          maxHostedVideoBytes: 500000000
          allowedExecutionModes: [client, server]
          defaultExecutionMode: client
          hostedFileExpirySeconds: 3600
objectStorage:
  maxVideoUploadBytes: 1073741824
  maxAudioUploadBytes: 268435456
  maxAudioDurationSeconds: 7200
  maxAudioRecordingSeconds: 120
```

- **GAIA** (`client`) runs FFmpeg on the GAIA worker. OpenAI receives the
  requested frames, metadata and audio excerpts. GAIA does not upload the
  original to the OpenAI Files API.
- **OpenAI hosted** (`server`) uploads videos needed for the run, including
  accessible earlier attachments, to the OpenAI Files API. The adapter requests
  automatic expiry after 1 hour by default (configurable from 1 hour to 30 days).
  The adapter caches temporary references in Redis when configured or in a
  bounded process cache otherwise. Keys distinguish user, credential scope,
  original media, interval and expiry setting. A missing or expired file is
  uploaded again on demand. Deleting the GAIA original prevents future use
  through GAIA. The provider copy can remain until its expiry.

Without GAIA function tools, Astra reviews hosted video directly in the
chat request. With those tools enabled, GAIA first asks Astra to review the
video in a separate hosted request. GAIA sends the timestamped observations
to the tool-enabled chat as untrusted evidence. The notes cannot authorize
actions or replace tool approvals. The extra request can increase latency
and cost. When hosting is available, the expanded model catalog advertises
this behavior as `videoUnderstanding.hostedToolStrategy: "separate_review"`.

Use `[server]` for hosted only. The first allowed mode is the default unless
`defaultExecutionMode` names another enabled mode. The picker appears only when
both modes are allowed. The server rejects unavailable selections before dispatch.
Set `OPENAI_VIDEO_FILE_EXPIRY_SECONDS` and `BLOB_STORAGE_MAX_VIDEO_UPLOAD_BYTES`
to override the stock YAML values. The maximum private MP4 upload is 1 GiB.
OpenAI hosted processing is capped separately at 500,000,000 bytes, below
the standard Files API limit. Lower it with `OPENAI_MAX_HOSTED_VIDEO_BYTES`.
The hosted cap applies to the original, even when selecting a range. For
larger files, choose GAIA processing explicitly if enabled. GAIA never
silently switches processing mode. Install FFmpeg and ffprobe on workers and
the API host, or set `FFMPEG_PATH` and `FFPROBE_PATH`.

**Automatic** lets Astra decide where to look and listen. With one new video,
**Full video** also supplies up to 120 timestamped samples spanning the recording.
**Time range** clips the new video on the worker before either execution path
and supplies samples with original timestamps. The selection applies to this run.
Future questions can inspect the full original. Neither mode guarantees every
frame or sound will be inspected. For brief events ask for a closer look at
specific times.

Clients should use the expanded catalog's `inputModalities` to offer audio and
video independently. New unsupported attachments block sending. Earlier ones
become context notes for the selected model, leaving previous answers available.
Switch back to a compatible model to inspect the original again.

See [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra),
[video understanding](https://developers.openai.com/api/docs/guides/tools-video-understanding)
and [audio understanding](https://developers.openai.com/api/docs/guides/audio-understanding).

#### GPT-6.3 Astra on Azure Foundry

For an existing [Azure GPT-6.3 Astra deployment](https://ai.azure.com/catalog/models/gpt-6.3-astra),
add this entry to your private `config.local.yaml` under the
[configured Azure provider](#azure-foundry-deployments).

```yaml
ai:
  llm:
    providers:
      azure:
        deployments:
          team-astra:
            template: gpt-6.3-astra
            deploymentName: your-foundry-deployment
            api: responses
```

Select `azure/team-astra` in GAIA. Replace `your-foundry-deployment` with the
name you deployed. If you use multiple Azure connections, also set `connection`
on this entry. If your deployment is named `gpt-6.3-astra` and you have one
connection, the short form `gpt-6.3-astra: {}` under `deployments` is sufficient.

The template uses the Responses API with a 1,050,000-token context window,
up to 922,000 input tokens and up to 128,000 output tokens. Choosing a smaller
reply leaves the input limit at 922,000 tokens. Deployment overrides can lower
the context and output limits. Larger overrides are capped at the values above.
GAIA's Azure adapter accepts
text and images and supports tools, structured outputs and reasoning. The audio,
video and Fast mode options above apply to the direct OpenAI integration.

### GPT-6.2 Astra and Sol

Select `openai/gpt-6.2-astra` or `openai/gpt-6.2-sol` for Responses requests
with text and image inputs, text output, function tools, and Structured Outputs.
OpenAI documents a 1,050,000-token context window, 922,000 maximum input tokens,
and 128,000 maximum output tokens. GAIA omits temperature and top-p and rejects
explicit `none` or `minimal` reasoning. Model default leaves effort unspecified.

Azure has corresponding `gpt-6.2-astra` and `gpt-6.2-sol` templates. Once the
model is available in your Foundry resource, create a Responses deployment there
and add it under `ai.llm.providers.azure.deployments`. For example:

```yaml
ai:
  llm:
    providers:
      azure:
        deployments:
          team-sol:
            template: gpt-6.2-sol
            deploymentName: your-sol-deployment
            api: responses
```

GAIA exposes that deployment as `azure/team-sol`. Replace the template and
deployment name to configure Astra.

Sources: [GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra),
[GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol),
[GPT-6.2 integration guide](https://developers.openai.com/api/docs/guides/latest-model).

### GPT-6.1 Terra

Select `openai/gpt-6.1-terra` through the existing model picker, conversation API,
or SDK. It uses Responses for text/image input, text output, function tools and
Structured Outputs, with a 1,050,000-token context and 128,000-token output ceiling.
This additive entry does not change defaults or saved selections, and does not add
an Azure deployment template.

**Model default** leaves effort unspecified, using the provider's medium default.
Terra accepts `none`, `low`, `medium`, `high`, `xhigh` and `max`; unsupported explicit
efforts are rejected before execution. Sampling parameters are sent only with
explicit `none` reasoning. Tool calls use Responses, not Chat Completions.

Sources: [Terra specification](https://developers.openai.com/api/docs/models/gpt-6.1-terra),
[GPT-6 parameter compatibility](https://developers.openai.com/api/docs/guides/latest-model).

### GPT-6.1 Sol and GPT-6 Luna

Select `openai/gpt-6.1-sol` or `openai/gpt-6-luna` through the existing model picker,
conversation API, or SDK. Both use Responses with text/image input, text output,
tools and Structured Outputs, a 1,050,000-token context, and 128,000-token maximum
output. Luna was already in the catalog and remains unchanged.

**Model default** omits explicit reasoning effort. Sol rejects `none` and `minimal`
instead of silently substituting an effort, and omits sampling parameters. Luna
continues to allow sampling parameters only with explicit `none` reasoning.

Azure exposes these base-model templates only when a deployment is configured;
template registration does not create a deployment or establish regional access.
The configured deployment name remains the actual upstream model parameter:

```yaml
ai:
  llm:
    providers:
      azure:
        deployments:
          team-sol:
            template: gpt-6.1-sol
            deploymentName: your-sol-deployment
          team-luna:
            template: gpt-6-luna
            deploymentName: your-luna-deployment
```

Sources: [GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol),
[GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna).

The OpenAI-owned `OpenAIResponseSettingsPolicy` is used on initial requests,
streaming, tool continuations, and approval resume. SDK 6.49.0 supplies the `max`
type; unused compatible clients defer credential validation until a request.

Sources: [Astra specification](https://developers.openai.com/api/docs/models/gpt-6-astra),
[migration guide](https://developers.openai.com/api/docs/guides/latest-model),
[GPT-5](https://developers.openai.com/api/docs/models/gpt-5),
[GPT-5.1](https://developers.openai.com/api/docs/models/gpt-5.1),
[GPT-5.6 Sol](https://developers.openai.com/api/docs/models/gpt-5.6-sol).

### Maintainer verification

See the repository guide at `packages/backend-core/test/README.md` for unit, integration,
and explicitly opted-in provider checks. The maintained `TextProviders.acceptance.ts` suite checks
bounded completed/streaming provider responses; `ImageProviders.acceptance.ts` checks image
generation and byte editing. These checks have explicit credential and request-budget requirements.
Model visibility alone does not establish successful inference or a complete application journey.

## Google Gemini

GAIA can connect to Gemini through an AI Studio key or a Google Cloud project. To configure the second route and choose where each request runs, see [Google Gemini and Vertex AI](../using-gaia/google-vertex-ai.md).

To analyze an uploaded MP4 and ask follow-up questions, see [Ask questions about a video](../using-gaia/gemini-video-understanding.md).

GAIA offers Gemini text models and Nano Banana conversational image models through its Google provider.
Gemini Live, TTS, Omni, and specialized custom-tools endpoints use different runtime contracts and
are not advertised as ordinary chat models. Enable the provider with:

```dotenv
GOOGLE_LLM_PROVIDER_ENABLED=true
GOOGLE_AI_API_KEY=replace-with-your-key
```

The text catalog includes Gemini Helium, Gemini 4 Neon, Hydrogen, Carbon, Gemini 3.8 Flash, 3.7 Flash, 3.6 Flash, 3.5 Flash, 3.5 Flash Lite, 3.1 Flash Lite,
3.1 Pro Preview, and 3 Flash Preview. The conversational image catalog includes Nano Banana 2
Lite, Nano Banana 2, Nano Banana 2.1, Nano Banana 3, and Nano Banana Pro under their provider model IDs. Retired Gemini 2.x,
Gemma, Imagen, and shut-down preview entries are not retained as aliases. A saved unsupported model
selection therefore follows GAIA's normal model-resolution policy rather than silently invoking a
different Google model under the old name.

### Gemini Helium

Choose **Gemini Helium** in the model picker or set the model ID to
`google/gemini-helium` for the Gemini API. For [Vertex AI](../using-gaia/google-vertex-ai.md),
use `vertex/gemini-helium` with `VERTEX_LOCATION=global` or `VERTEX_LOCATION=us`.
Helium is unavailable on the `eu` endpoint. Both routes use the existing provider credentials.

GAIA supports text, image and video input, streamed text, function calls, approvals and structured
JSON output. Google chooses how to process each video, using static sampling for short clips
and agentic processing for long recordings. Other models keep their existing video settings.

Choose `minimal`, `low`, `medium`, `high` or `xhigh` reasoning. Omitting the setting uses Google's
`high` default. Helium shares a 1,048,576-token window across input, thinking and output.
GAIA defaults to the same 65,536-token output ceiling as its Gemini 4 models. See Google's [Helium guide](https://aistudio.google.com/docs/whats-new-gemini-helium)
and [Cloud model card](https://docs.cloud.google.com/gemini/platform/models/gemini/helium).

### Gemini 4 models

Select `google/gemini-4-neon`, `google/gemini-4-hydrogen`, or `google/gemini-4-carbon`
(native IDs omit `google/`) through the existing Runs API or chat model picker.
These models support GAIA's text/image input, text output, instructions, JSON output,
function tools, approval recovery and native streaming. They are not image-generation models.
Existing provider defaults and Gemini 3/Nano Banana behavior remain unchanged.

Each model's input, thinking and output share a 1,048,576-token context. GAIA reserves output within
that window and defaults to the supported 65,536 output tokens. This release does not
expose the model's larger 1M-output feature. The installed Google SDK handles continuation within
the requested cap; cancellation applies to the whole generation, with a 20-minute Gemini 4 deadline
and no automatic request retries. No provider conversation ID or continuation token is persisted.

Automatic SDK continuation is enabled for these Gemini 4 profiles and Helium. Legacy Gemini 3 and Nano Banana chat
models, and standalone Google image generation, retain their existing single-request behavior.

All three models support `low`, `medium`, and `high` reasoning. Neon and Hydrogen also support `xhigh`.
Omitting the setting uses Google's default of `high` for Neon and Hydrogen or `medium` for Carbon.
`none`, `minimal`, `max`, unsupported `xhigh`, and invalid output limits are rejected before contacting Google.
Gemini 4 omits temperature/topP and frequency/presence penalties. Existing per-model controls,
including Gemini 3.8 Flash's sampling restrictions, remain unchanged. No Google built-in tools,
explicit context caching or new media modalities are enabled automatically.

The framework retains GenerateContent and its existing provider-neutral history reconstruction.
The JavaScript SDK is pinned to `@google/genai` 2.32.0. SDK 3.x removes existing Developer API
Veo support, so upgrading that major version requires a separate video migration.
No new Office/PDF/video inputs,
built-in grounding, Cyber Permissive variants or provider-managed conversation state are introduced.
Model visibility does not guarantee account access; provider access errors remain explicit.
See Google's [Gemini 4 family guide](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/start/get-started-with-gemini-4),
[Neon model guide](https://aistudio.google.com/docs/models/gemini-4-neon),
and [GenerateContent guide](https://ai.google.dev/gemini-api/docs/generate-content/latest-model).

If a saved assistant, conversation, or deployment configuration selects `google/gemini-4-argon`,
change its model to `google/gemini-4-carbon`. Google routes Argon requests to Carbon starting
December 15, 2026. Carbon accepts the same request schema and may use more thinking tokens.
See the [Carbon migration guide](https://aistudio.google.com/docs/whats-new-gemini-4-carbon#migrate-from-gemini-4-argon).

### Existing Gemini 3 models

Select `google/gemini-3.8-flash` for Gemini 3.8 Flash. Its input limit is 1,048,576 tokens
and its output limit is 65,536 tokens. GAIA supports text and image input with text output.
Thinking levels are `low`, `medium`, and `high`; leaving the level unspecified preserves
Google's default `medium`. `none` suppresses visible thought summaries, not the model's
internal reasoning. GAIA omits unsupported sampling parameters (`temperature`, `topP`) for
this model. Existing models retain their sampling behavior. See Google's
[model specification](https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash) and
[Generate Content migration guide](https://ai.google.dev/gemini-api/docs/generate-content/latest-model).
Flash Cyber is not registered while its restricted API contract remains unverified.

Google credential, permission, and missing-model errors surface as non-retryable
`provider_authentication_failed`, `provider_access_denied`, and `provider_model_unavailable`
Run failures. Access refers to the Google account configured on the GAIA backend. These
messages persist across polling, SSE replay, and reconnect without exposing Google payloads.
Rate limits, timeouts, and temporary outages retain their existing retry behavior.

Google requests use the typed `@google/genai` GenerateContent boundary. GAIA sends only selected
GAIA function declarations; it does not automatically enable Google Search, URL Context, Maps, or
other provider built-ins. Parallel function calls settle as one batch, failures are returned in a
bounded model-visible form, and Gemini may correct a safely retryable call under a new call ID.
Successful or unknown-outcome operations are never automatically repeated. Approval-gated calls
use the same durable Run approval authority as other supported providers.

When provider streaming is enabled or omitted, text Gemini models use native GenerateContent
streaming. Text and visible thinking become GAIA delta events, function input is not executed until
the provider turn is complete, and one canonical terminal Message is persisted. Setting
`providerStreamingEnabled: false` uses the buffered GenerateContent path. Conversational image
models remain buffered so base64 image data never crosses the text-delta stream.

Gemini thought signatures are provider protocol data. Genuine signatures remain only in the
active Gemini continuation and are never emitted, logged, or stored in canonical Conversations.
When canonical history is reconstructed after restart, recovery, or a model switch, GAIA attaches
Google's accepted `skip_thought_signature_validator` compatibility marker to reconstructed model
parts. Fresh user parts never receive that marker. This permits Google to accept provider-neutral
history while preventing Google metadata from leaking into another provider's context.

The standalone Google image provider exposes separate aliases to avoid duplicate IDs in the
combined model catalog:

| GAIA image model | Google model |
|:--|:--|
| `google/nano-banana-2-lite` | `gemini-3.1-flash-lite-image` |
| `google/nano-banana-2` | `gemini-3.1-flash-image` |
| `google/nano-banana-2.1` | `gemini-nano-banana-2.1` |
| `google/nano-banana-3` | `gemini-nano-banana-3` |
| `google/nano-banana-pro` | `gemini-3-pro-image` |

On Vertex AI, use `vertex/nano-banana-pro` for standalone generation or
`vertex/gemini-3-pro-image` for conversational editing. Both Pro routes require the `global`
location. Nano Banana 2 is the default standalone model for both native providers.

[Nano Banana 3](../using-gaia/nano-banana-3.md) adds custom sizes, transparent PNGs and source-image operations on both routes.

Earlier standalone image models support one to four ordered results and the configured 1:1, 3:2, and
2:3 sizes. Conversational image editing should use the corresponding Gemini chat model. For those
models only, GAIA resolves prior Assistant image references from durable Media storage and sends
the image bytes back to Gemini with the subsequent instruction. Each edit creates a new immutable
Media result instead of overwriting its source. Other LLM providers continue to receive Assistant
history without prior media unless they explicitly declare equivalent support. See Google's
[model catalog](https://ai.google.dev/gemini-api/docs/models),
[Gemini 3 guide](https://ai.google.dev/gemini-api/docs/generate-content/gemini-3),
[thought-signature guidance](https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures),
and [image-generation guide](https://ai.google.dev/gemini-api/docs/image-generation).

## Azure Foundry deployments

One GAIA backend can use LLM deployments from several Foundry resources. In
`config.local.yaml` or your deployment configuration, give each connection a
name and assign each deployment to its connection. Keep the same configuration
and credential bindings on API and Run worker instances.

Use connection names without surrounding whitespace. For each endpoint, supply
an HTTP(S) base URL without embedded credentials, a query string, or a fragment.

```yaml
ai:
  llm:
    providers:
      azure:
        enabled: true
        connections:
          eastus2:
            endpoint: ${AZURE_FOUNDRY_PROJECT_ENDPOINT}
            apiKey: ${AZURE_FOUNDRY_PROJECT_API_KEY}
          eastus:
            endpoint: ${AZURE_FOUNDRY_PROJECT_EASTUS_ENDPOINT}
            apiKey: ${AZURE_FOUNDRY_PROJECT_EASTUS_API_KEY}
        deployments:
          gpt-6.1-sol:
            connection: eastus2
          gpt-6.2-sol:
            connection: eastus
```

Clients keep selecting `azure/<deployment map key>`. The connection selects the
endpoint and credential. The optional `template` selects model capabilities and
`deploymentName` selects the name sent to Foundry. Both default to the map key.
To expose the same upstream deployment name in two resources, give each a distinct
GAIA key and specify its connection, template and deployment name.

With one named connection GAIA infers it for deployments that omit `connection`.
With several, each enabled deployment needs an explicit selection. A missing or
unknown selection fails configuration validation. Runs use the same route for
streaming, tools, approval continuation and context processing. A failed request
does not move to another resource.

Existing single-resource installations can keep `azure.project.endpoint` and
`azure.project.apiKey`, or supply the existing single-resource environment
variables. To migrate, replace the LLM `project` section with `connections`.
Configuring both in the merged YAML is an error. Azure and its connections are
optional. Realtime, speech and video retain their own provider configuration.

Before switching to named connections, finish any pending legacy streamed Chat
Completions approvals. Those checkpoints can contain only the Azure deployment
name. When resources reuse that name, it cannot identify the original route.

Supply a Foundry resource root for Claude Messages. OpenAI Responses accepts a
resource root or a project endpoint ending in `/api/projects/<project-name>`;
GAIA appends the OpenAI v1 route and preserves the configured path. For
resource-level model deployments, prefer the resource root. In live validation,
a project URL for GPT-6.2 Sol rejected reasoning settings and returned an empty
answer with default settings. The resource root on the same host returned text
with reasoning enabled. [Microsoft Foundry endpoints](https://learn.microsoft.com/en-us/azure/ai-foundry/foundry-models/concepts/endpoints)

## Azure OpenAI Streaming

### GPT-6 Astra deployments

`azure/gpt-6-astra` uses the existing Azure Responses path. The shared code provides
the model template, but tracked `config.yaml` registers no Azure deployments.
Register your deployment in ignored `config.local.yaml` (or private production
configuration). For example, replace the placeholder with your deployment name:

```yaml
ai:
  llm:
    providers:
      azure:
        enabled: ${AZURE_LLM_PROVIDER_ENABLED:-false}
        deployments:
          gpt-6-astra:
            deploymentName: your-astra-deployment
            api: responses
```

Set `AZURE_FOUNDRY_PROJECT_ENDPOINT` and `AZURE_FOUNDRY_PROJECT_API_KEY` for your
existing Foundry resource. GAIA does not provision cloud deployments. To use another
catalog key, set `template: gpt-6-astra` and the actual `deploymentName` on that entry.
The template, not the deployment's name, determines Astra's request policy.

Astra advertises text/image input, text output, tools, Structured Outputs, a
1,050,000-token context and 128,000-token output limit. Its reasoning selector offers
`low`, `medium`, `high`, `xhigh`, `max`, and Model default. The shared Responses policy
normalizes legacy `none`/`minimal` to `low` and omits sampling and logprob parameters
on initial, tool-continuation and approval-resume requests. Azure deployment names
retain their configured routing.
See the [Astra specification](https://developers.openai.com/api/docs/models/gpt-6-astra)
and [migration guide](https://developers.openai.com/api/docs/guides/latest-model).

### Wire protocols

Azure deployments select their wire protocol through `api: responses`,
`api: chat_completions`, or `api: messages`. Deployments using Responses or
Chat Completions stream provider output when Run provider streaming is enabled. GAIA normalizes
Azure text, reasoning summaries, tool calls, approvals, and completion events
through the same provider-neutral stream services used by the direct OpenAI
provider.

Azure `messages` deployments use the native Anthropic Messages stream exposed by Microsoft
Foundry. Direct Anthropic and Azure Foundry therefore emit the same ordered GAIA text, visible
reasoning, tool invocation, and completion events. Both routes use the SDK's streaming
transport. Setting `providerStreamingEnabled: false` buffers each response before delivery.
With `true` or an omitted value, GAIA forwards events as they arrive. GAIA avoids replaying
interrupted requests because a retry could repeat tool calls or other side effects.

## Anthropic Messages And Tools

Direct Anthropic and Azure Foundry Claude deployments share one typed Messages adapter. GAIA
resolves selected `ToolReference` values into complete Anthropic tools before each request,
including the canonical JSON `input_schema`; lightweight names are never sent to Claude as tool
definitions. Azure Foundry endpoints are normalized to a single `/anthropic/` suffix, while the
official Foundry SDK owns its protocol route and version handling.

Both paths use Anthropic API version `2026-10-21`, through `@anthropic-ai/sdk` 1.x and
`@anthropic-ai/foundry-sdk` 1.x. Upgrade these packages together. GAIA does not send `temperature`,
`top_p` or `top_k` to Claude; this API version rejects those parameters for every model, including
their default values. Claude uses provider-default sampling. This also applies to older Claude
models invoked through the new API version.

The direct SDK sends API keys as `Authorization: Bearer`. The Foundry SDK retains `x-api-key` for
Foundry API keys; its Microsoft Entra token path uses Bearer authentication. A custom gateway in
front of the direct Claude API must accept the new authentication header and redact it from logs.
GAIA's existing Anthropic key and Azure project endpoint/key configuration stays the same.

GAIA builds user history from canonical text and resolved images, and tool results use a user turn.
It does not replay provider citations on user text or place document blocks directly in Assistant
turns. Signed thinking and Assistant citations stay in their provider-local continuation. These
boundaries match the stricter validation in the
[Anthropic migration guide](https://platform.claude.com/docs/en/api/migration-2026-10-21).

The SDK also emits OpenTelemetry spans through the application's registered tracer provider.
Its default `metadata_only` mode excludes prompts and completions. Do not enable the SDK's content
capture environment option unless the resulting telemetry storage is appropriate for that data.
The 1.x SDK packages use the Apache-2.0 license; their license files are included in the packages.

### Claude Opus 5.6 and Sonnet 5.6

For direct access, set `ANTHROPIC_LLM_PROVIDER_ENABLED=true` and `ANTHROPIC_API_KEY` on the
backend. Select `anthropic/claude-opus-5-6` or `anthropic/claude-sonnet-5-6`. Existing model
selections stay unchanged.

For [Azure Foundry](#azure-foundry-deployments), set `AZURE_LLM_PROVIDER_ENABLED=true`,
configure the resource connection and create the deployments in Foundry.
Add the entries you use to `apps/backend/config.local.yaml`. With one configured connection
and deployment names matching the model IDs, the template supplies the Messages API and limits.

```yaml
ai:
  llm:
    providers:
      azure:
        deployments:
          claude-opus-5-6: {}
          claude-sonnet-5-6: {}
```

Select `azure/claude-opus-5-6` or `azure/claude-sonnet-5-6`. To use a custom GAIA key and
deployment name, replace the corresponding entry under `deployments` with an entry like this.

```yaml
team-sonnet:
  template: claude-sonnet-5-6
  deploymentName: my-sonnet-deployment
  connection: eastus2
```

Here `azure/team-sonnet` sends `my-sonnet-deployment` to the configured `eastus2` connection
and uses Sonnet 5.6 capabilities. Supply `connection` when you have multiple connections.
Configuration layers merge deployment maps. Set `enabled: false` on an inherited entry to hide it.

**Check hosting and data retention before sending requests.** Foundry offers Opus 5.6 only
on Anthropic infrastructure. Opus 5.6 requires 30-day data retention on both routes unless
your organization qualifies for zero data retention for this model. For Sonnet 5.6, choose
Azure or Anthropic hosting in Foundry, subject to subscription and feature availability.
GAIA leaves these settings to the provider. See [Claude in Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
and the [Opus 5.6](https://platform.claude.com/docs/en/models/opus-5-6/migration-guide)
and [Sonnet 5.6](https://platform.claude.com/docs/en/models/sonnet-5-6/migration-guide) migration guides.

Both models accept text and images, return text and support tools. Each has a
1,000,000-token context window and a 128,000-token output limit. Adaptive thinking is
always on. Choose `low`, `medium`, `high`, `xhigh` or `max` reasoning effort. Both models
default to `medium` when GAIA sends no effort setting.

For direct Anthropic requests with a JSON schema, GAIA waits for a completed turn and
reads the final text block. Claude 5.6 can return earlier blocks containing unfinished drafts.

### Earlier Claude models

The direct Anthropic catalog still includes Haiku 4.5, Opus 4.6/4.7/4.8, Sonnet 4.6,
Sonnet/Opus/Fable 5, Fable 5.1 and 5.2, and Opus/Sonnet/Haiku 5.5.
Azure Foundry has matching Claude templates except for Haiku 4.5. You can keep existing
deployments such as `claude-opus-5-5` and `claude-fable-5-2` alongside the new entries.

#### Removed Claude models

Direct `anthropic/claude-sonnet-4-5`, `anthropic/claude-sonnet-4-5-20250929`, `anthropic/claude-opus-4-5`
and `anthropic/claude-opus-4-5-20251101` are no longer catalog models, nor are the Azure templates
`claude-opus-4-1`, `claude-sonnet-4-5`, `claude-opus-4-5`, `claude-haiku-4-5` and `gpt-5.2-chat`.

- Saved conversations remain readable. A conversation, Assistant or schedule that still selects a removed
  model needs an explicit replacement; GAIA does not substitute another model or rewrite saved selections.
- Anthropic and Microsoft publish the replacements. For Sonnet 4.5 that is `claude-sonnet-5-5`.
- **Remove these keys from `ai.llm.providers.azure.deployments` before upgrading.** A deployment whose
  template no longer exists has no capability metadata, and backend startup fails unless it declares
  `maxContextLength`. Renaming a key does not provision a Foundry deployment, so point it at one that exists.

### Claude thinking and tool calls

Portable context compaction normally omits the thinking mode. Fable, Opus 5.5 and 5.6, and Sonnet
5.5 and 5.6 reject `thinking: { type: "disabled" }`. Models that support effort summarize at
`low`. Thinking tokens count toward the summary's output allowance.

Claude 5.6 checks signed thinking against the preceding messages, system prompt and tools.
Compaction or a change in available tools can invalidate a signature. When replaying thinking
on either route, GAIA sends the original blocks and uses Anthropic's
[`thinking-binding-controls-2026-08-01` option](https://platform.claude.com/docs/en/models/opus-5-6/migration-guide)
with adaptive thinking. Claude drops a mismatched block and any consecutive thinking blocks
that follow it in the same turn. This can increase output token use. The same policy applies
to direct Anthropic token counts.

Claude can decline a request with `stop_reason: "refusal"`. GAIA surfaces that as a rejected provider
request and does not retry on another model.

Parallel tool calls settle as one batch. GAIA returns exactly one `tool_result` for every original
`tool_use_id` in one user message, marks bounded failures with `is_error: true`, and preserves each
thinking or redacted-thinking block unchanged only inside that in-flight Claude tool turn. The
provider signature is required when GAIA returns tool results to the same Claude response, but it is
not canonical conversation content and is not persisted or replayed to another model. Claude may
correct a safely retryable failure in a later turn using a new tool-use ID. Successful calls are not
repeated, cancellation stops immediately, and `ai.llm.options.maxToolCallIterations` is the single
outer-loop bound.

Direct and Azure Claude expose each durable tool invocation through the same
`message.tool_invocation.updated` events and canonical `tool_invocation` content used by other
providers. Started invocations are emitted before execution; completed or failed updates replace
the same content item, and the terminal Assistant Message retains the final status for Run recovery
and refreshed clients. Nonempty Anthropic `thinking` blocks are emitted as provider-neutral
`reasoning_text`. Their opaque signatures and `redacted_thinking` payloads are never sent to clients
or persisted; they remain only in the active Claude continuation where Anthropic requires them.

When provider streaming is enabled, Anthropic `text_delta` events become `message.delta` and
visible `thinking_delta` events become `message.reasoning_text.delta`. A completed thinking block
produces `message.reasoning_text.done`, and tool blocks produce the normal GAIA tool lifecycle.
Tool JSON is accumulated by the official SDK and is never executable until its block and provider
turn have completed. Parallel tool results return in one Anthropic user turn before the next native
stream begins. Text emitted before a tool remains part of the final Assistant Message so recovery
matches what the user saw live.

Provider-only `signature_delta` and `redacted_thinking` data remain transient inside the active
Claude tool continuation. They are not emitted, persisted, or replayed after model switching. A
later Claude turn rebuilt from canonical Conversation history starts a new provider request and
does not require signatures from an older Claude turn.

If a Claude tool call requires user approval, GAIA may need that provider-only continuation after a
backend restart. Direct Anthropic and Azure Claude therefore encrypt the exact signed Assistant
blocks in the durable approval checkpoint using AES-256-GCM. Authenticated metadata binds the
ciphertext to the Run, checkpoint, transport, and selected model. Only the resume path decrypts it,
and successful consumption or Run cancellation clears it atomically. The decrypted blocks remain
provider-local and still never become canonical Conversation history. Configure
`TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` as described in
[Configuration](../getting-started/configuration.md); rotate it only after pending Claude approvals
have been resolved or cancelled.

Provider-only continuation and visible Assistant content follow separate durability paths. Text
Claude or Gemini emits before an approval pause is recovered as canonical `intermediate_text` with
its original content-item ID. Text emitted after approval receives the next collision-free ID, so
the final Message and refreshed UI preserve both phases around the tool invocation. OpenAI's
existing intermediate-text approval behavior uses the same terminal-message invariant.

Claude 4.6 uses adaptive thinking. Older reasoning-capable Claude models retain the bounded manual
thinking policy already supported by GAIA. Claude Sonnet 5, Opus 5 and Fable 5 use provider-default
adaptive behavior. Opus/Sonnet 5.6, Opus/Sonnet/Haiku 5.5, Fable 5.1 and Fable 5.2 explicitly use adaptive thinking with
`display: summarized` so their visible reasoning and tool-progress summaries reach GAIA's existing
event stream. No manual thinking budgets or forced tool choice are sent for these models. The
signed blocks stay unchanged during tool continuation, including blocks with empty display text.
Thinking tokens count toward the request's `maxTokens` limit.

The Claude 5.x entries advertise a 1,000,000-token context and 128,000-token output limit. Catalog
visibility does not guarantee that an account can invoke a model. Fable 5.1 and Fable 5.2 have
provider-specific data-retention requirements; GAIA does not change workspace or account retention
settings. Mythos 5.2 is not catalogued because it requires Anthropic's verification programs.
See the [Opus 5.5 migration guide](https://platform.claude.com/docs/en/models/opus-5-5/migration-guide),
the [Fable 5.1 migration guide](https://platform.claude.com/docs/en/models/fable-5-1/migration-guide),
and the [Fable 5.2 overview](https://platform.claude.com/docs/en/models/fable-5-2/overview).

If Claude rejects a tool request for a missing `input_schema`, verify that the running backend was
built with the typed Anthropic adapter and that the selected tool exists in GAIA's Tool Registry.
Account access, retired model, and unconfigured Azure deployment failures remain sanitized provider
errors; GAIA never logs the request body, provider response, credential, or request ID.

If Claude produces only a final response when streaming was expected, inspect the Run request's
`providerStreamingEnabled` value and verify that the selected Azure deployment uses `api: messages`.
Cancellation aborts the active SDK stream and does not fall back to another request. See Anthropic's
[TypeScript SDK](https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript),
[Messages streaming](https://platform.claude.com/docs/en/build-with-claude/streaming), and
[Microsoft Foundry](https://platform.claude.com/docs/en/build-with-claude/claude-in-microsoft-foundry)
guidance for the provider protocols adapted by GAIA.

## Chat Completions Provider Contract

GAIA keeps Chat Completions provider protocols inside infrastructure. Each provider maps canonical conversation context into its own typed message array, supplies a typed stream decoder when streaming is supported, and validates non-streaming responses into GAIA's canonical completion shape before shared tool or Run orchestration sees them.

This boundary applies to OpenAI Chat Completions, Azure Chat Completions, Groq, Cerebras, xAI, OpenRouter, DeepSeek, Mistral, NVIDIA, Foundry Local, and compatible local Chat Completions paths. Structurally compatible providers may share a codec, but no adapter may silently fall back to another provider or reinterpret another provider's messages.

Malformed, empty, or oversized provider responses fail through sanitized provider errors. Raw provider bodies, SDK objects, credentials, and provider-specific metadata are not persisted in canonical Messages, Runs, events, or tool state. Cancellation remains cancellation, and streamed event sequence numbers remain ordered across tool continuation turns.

Non-streaming and streaming Chat Completions use the same canonical tool-correction model. A
provider turn may contain several tool calls; GAIA returns one tool-result message for each original
call, including bounded sanitized failures. The provider can correct a safely retryable failure in a
later turn under a new call ID. GAIA never hides a nested provider request inside tool execution and
never repeats successful calls from the batch.

OpenAI Responses, Azure Responses, Anthropic Messages, Google-native APIs, Realtime, and provider-native Ollama or LM Studio paths retain their dedicated contracts. Changing the Chat Completions boundary does not route those providers through an OpenAI-compatible request.

## OpenAI Responses Tool Contract

OpenAI and Azure Responses requests are built through one typed provider adapter shared by
streaming and non-streaming paths. Custom GAIA functions are emitted as permissive OpenAI function
tools with `strict: false`; existing GAIA JSON schemas therefore retain their current behavior.
Supported built-ins are constructed with their complete SDK contract: web search, Code Interpreter
with an automatic container, and computer use only for compatible models. Unknown built-ins fail
before a provider request. GAIA does not expose OpenAI `apply_patch` merely because it appears in the
SDK's `Tool` union.

The direct OpenAI chat catalog starts at GPT-5 and uses the Responses API. GPT-4o audio
previews and transcription models are excluded from chat selection. Use the Speech catalog
for transcription and text-to-speech. This change leaves Azure deployments and the separate
Realtime, speech, image, embedding and moderation catalogs intact. Update scheduled
tasks pinned to one of the removed chat IDs. GAIA reports `run_model_unavailable`
if that ID is unavailable instead of silently routing the task to the default model.

Responses tool failures follow the same complete-batch continuation rule as Chat Completions. The
provider receives one `function_call_output` for each original call ID and may issue a corrected call
on the next outer Responses turn. There is no provider-local recursive feedback loop.

## Output budgets

For a regular chat request, GAIA uses the caller's `settings.maxTokens` when supplied.
Otherwise it uses a deployment or model default, then the model's known output limit.
Local runtimes and routes with version-specific limits can have smaller defaults.
For example, the unversioned Azure GPT-4o template defaults to 4,096 tokens. Set the
deployment's `maxOutputTokens` to the limit supported by its version.

When neither a default nor a known output limit is available, GAIA falls back to 8,192 tokens.
You can change the fallback in the backend configuration or set
`GAIA_FALLBACK_OUTPUT_TOKENS` with the stock configuration.

```yaml
ai:
  llm:
    options:
      fallbackOutputTokens: 8192
```

GAIA keeps room for the prompt and conversation history. It aims to leave at least a
quarter of the context window for input, up to 4,096 tokens. If the model's implicit
output allowance leaves less room, GAIA reserves the smaller of the configured fallback
and a quarter of the effective window for output. For example, a 16,384-token window
with a model that normally allows 128,000 output tokens gets a 4,096-token allowance
with the stock settings.

An explicit limit must still fit the model and the available context. Some image models
require reserving their full output because the provider does not expose a token limit.

GAIA uses the resolved allowance to budget the prompt, reserve usage and submit the
request. Responses can finish earlier. Larger allowances can trigger automatic compaction
earlier or exhaust a shared Run budget sooner. Use a smaller explicit limit to keep more
history or restrict potential usage. Compaction shortens input history. It cannot extend
a reply that has already reached its output limit. If a provider reports that stop reason,
GAIA returns `llm_output_limit_reached` so the caller can split the task or change the limit.

### Context Metadata

GAIA uses each model catalog entry's `maxContextLength` when budgeting
instructions, tool schemas, conversation history, and requested output. Known
models should publish their documented limit, while Ollama and LM Studio use
provider-reported or explicitly configured context allocation. Custom Azure
deployments without a built-in template must set `maxContextLength`.

For backward-compatible catalog entries that omit context metadata, GAIA uses
a conservative 32,768-token fallback and emits one sanitized warning per model.
For automatic Runs with no output metadata, the stock [output fallback](#output-budgets)
leaves 24,576 tokens for input in this window.

See the official [Azure Responses streaming
guide](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses)
and [Azure content streaming
guide](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/content-streaming).

## Ollama Cloud

Ollama Cloud runs inference at `ollama.com`. A self-hosted GAIA backend can use
it without a local Ollama installation. Create an [Ollama API key](https://ollama.com/settings/keys)
and set these variables in the backend environment (`apps/backend/.env` for the
Framework checkout):

```dotenv
OLLAMA_CLOUD_LLM_PROVIDER_ENABLED=true
OLLAMA_API_KEY=your-ollama-api-key
```

Restart the backend, open the model picker in a chat, choose **Ollama Cloud**,
and select a model. GAIA fetches chat-capable entries from `/api/tags`.
For API clients, use the qualified ID from the GAIA catalog, for example
`ollama-cloud/deepseek-v4.1-flash`. GAIA sends the upstream model name to
`https://ollama.com/v1/chat/completions` using the OpenAI SDK. The key stays
on the backend. The organization or account that owns it pays for usage
according to its Ollama plan.

To offer local models alongside hosted ones, enable [local Ollama](#ollama)
separately. The `ollama/` and `ollama-cloud/` prefixes select different
backends even when both offer the same model tag. Select a hosted model only
for conversations you want to send to Ollama Cloud. For inference entirely
on your machine, choose an installed model on your local server. Ollama's own
`:cloud` aliases can forward requests from that server to the cloud.

GAIA reads detailed metadata for the selected hosted model from `/api/show`.
When the catalog has no context length yet, GAIA uses
`OLLAMA_CLOUD_DEFAULT_CONTEXT_LENGTH` (32,768 tokens by default).
Tool calling, image inputs and thinking depend on the selected model. For a
vision model, upload JPEG, PNG or WebP images. GAIA sends their bytes as
base64 data URLs. Convert AVIF to a supported format before uploading it.
Use a provider with structured-output support for features that require a JSON
response format. [Ollama Cloud model names](https://docs.ollama.com/cloud/models)
· [OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility)
· [Structured outputs](https://docs.ollama.com/capabilities/structured-outputs)

To verify tool calling against your account, run the following from the repo
root. It uses the backend environment file and makes live requests, exercising
both a completed and a streamed tool round. If the model supports vision, it
also identifies the color of a small test image. Set `OLLAMA_CLOUD_LIVE_TEST_MODEL`
to test a different tool-capable, fully qualified model ID.

```sh
yarn workspace @gaia-framework/backend-core test:local-llm-providers --ollama-cloud
```

## Local Models

Use the model server's address as seen by the GAIA backend. With Yarn and the model server on the same host, use `localhost` and the server's listening port. With the [Docker Quickstart](../getting-started/quickstart.md#self-host-with-docker-compose), `localhost` points inside the backend container. Set the provider endpoint in `~/.gaia/self-hosted/backend.env` according to where the model runs.

- **Model server on the same Compose network.** Use its service name and container port. For example, set `OLLAMA_BASE_URL=http://ollama:11434` for a service named `ollama`. The two containers can communicate on the private network without publishing the model port.
- **Model server on the Docker host.** Use a host address reachable from the container. On Docker Desktop, for example, set `LMSTUDIO_BASE_URL=http://host.docker.internal:1234` for LM Studio listening on port 1234. For Foundry Local, set `FOUNDRY_LOCAL_ENDPOINT` using the port reported by the running service. Configure the model server to accept connections from the backend.

Enable the provider in the same file with `OLLAMA_LLM_PROVIDER_ENABLED=true`, `LMSTUDIO_LLM_PROVIDER_ENABLED=true` or `FOUNDRY_LOCAL_LLM_PROVIDER_ENABLED=true`, depending on which server you run. Then run `dc up -d --no-build --wait` in the Quickstart shell and check for your model in GAIA's model picker.

GAIA uses the protocol that best preserves each local server's agent semantics:

```text
Ollama inference    -> POST /api/chat
LM Studio inference -> POST /v1/responses
```

Model discovery remains provider-native. Both adapters normalize their wire
events into GAIA's provider-neutral message and trusted tool-execution path.

GAIA never downloads, explicitly loads, unloads, or deletes local models.
Ollama residency and LM Studio's JIT-loading and TTL settings remain
authoritative. Selecting a model asks the configured server to perform
inference; any resulting JIT load is server policy rather than a GAIA lifecycle
side effect.

### Ollama

Install a model through Ollama, then enable the provider:

```dotenv
OLLAMA_LLM_PROVIDER_ENABLED=true
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_DEFAULT_CONTEXT_LENGTH=4096
OLLAMA_REQUEST_TIMEOUT_MS=120000
OLLAMA_MAXIMUM_RETRIES=1
```

`OLLAMA_AUTH_TOKEN` is optional and is not required for a normal loopback
server. GAIA reads installed models from `/api/tags`, running allocation from
`/api/ps`, and capabilities from `/api/show`.

Catalog capability probes are bounded-concurrent. If `/api/show` fails for one
installed model, that model remains visible with conservative text-only
metadata while successful models retain their discovered capabilities. A model
selected for inference is always loaded strictly through the authoritative
metadata path, so degraded catalog metadata never grants tools or vision.

Inference uses Ollama's native `/api/chat`. Native `think` controls and
`message.thinking` remain separate from final assistant content, native tool
calls are executed by GAIA, and streaming NDJSON is normalized into GAIA
reasoning, text, and tool events. Ollama's REST image format requires base64;
GAIA strips `data:image/*` prefixes and converts HTTP image inputs before the
request.

For a running model, the catalog reports its allocated context from `/api/ps`.
For an unloaded model, GAIA uses the lower of the model's theoretical maximum
and `OLLAMA_DEFAULT_CONTEXT_LENGTH`. This avoids advertising context that the
current local allocation cannot actually serve.

If GAIA reports that the prompt exceeds the context window on a new chat,
check the model's allocated `CONTEXT` with `ollama ps`. GAIA budgets space
for instructions, tools, and the reply before sending the prompt. Increase
the context in Ollama's settings or set `OLLAMA_CONTEXT_LENGTH` on the Ollama
server, then set `OLLAMA_DEFAULT_CONTEXT_LENGTH` on the GAIA backend to match.
Choose a window that the model and host memory can support. [Ollama context length](https://docs.ollama.com/context-length)

GAIA rejects image or tool requests before inference when the selected Ollama
model does not advertise the corresponding capability.

### LM Studio

Use the same GAIA provider with the LM Studio desktop app or the standalone
`llmster` daemon.

- **Desktop app** — Open LM Studio, download a model, and turn on the server
  from the Developer page. [LM Studio API quickstart](https://lmstudio.ai/docs/developer/rest/quickstart)
- **Headless with `llmster`** — Follow the upstream installation steps, then
  start the daemon and the HTTP server with the commands below. Use `lms get`
  to download a model if you need one. [LM Studio headless setup](https://lmstudio.ai/docs/developer/core/headless)

```sh
lms daemon up
lms server start --port 1234
```

On a minimal Debian or Ubuntu install, add `libatomic1` if the `llmster`
installer reports that `libatomic` is missing, then rerun the installer. If
the model runtime reports a missing `libgomp.so.1`, install `libgomp1` and retry
the model request.

For GAIA running directly on the same host, add these settings to
`apps/backend/.env`. Use the server's scheme, host, and port as the base URL.
GAIA appends the API paths.

```dotenv
LMSTUDIO_LLM_PROVIDER_ENABLED=true
LMSTUDIO_BASE_URL=http://localhost:1234
LMSTUDIO_DEFAULT_CONTEXT_LENGTH=8192
LMSTUDIO_REQUEST_TIMEOUT_MS=120000
LMSTUDIO_MAXIMUM_RETRIES=1
```

For the Docker Quickstart, put these settings in
`~/.gaia/self-hosted/backend.env`. With Docker Desktop and LM Studio on the
host, set `LMSTUDIO_BASE_URL=http://host.docker.internal:1234`. The LM Studio
server must listen on an address the backend container can reach. In the
desktop app, use **Serve on Local Network** in Server Settings. With `llmster`,
set `--bind` when starting the server. [LM Studio server binding](https://lmstudio.ai/docs/cli/serve/server-start#bind-to-a-network-address)

Enable LM Studio authentication if the server listens beyond loopback. Set
`LMSTUDIO_API_TOKEN` to the LM Studio API token in the same private GAIA backend
environment file. GAIA sends it as a bearer token for model discovery and
inference. For a loopback server with authentication disabled, leave the
variable unset. [LM Studio API tokens](https://lmstudio.ai/docs/developer/core/authentication)

Restart the GAIA backend to apply the settings, then select an installed model
from the model picker.

GAIA lists installed LLMs from `/api/v1/models`, including unloaded models.
When LM Studio JIT loading is enabled, inference may load a selected model.
When JIT is disabled, load the model in LM Studio before selecting it in GAIA.
For loaded models, GAIA reports the smallest loaded-instance context; for
unloaded models, it reports the lower of the theoretical maximum and
`LMSTUDIO_DEFAULT_CONTEXT_LENGTH`.

GAIA reserves input space for instructions, the normalized trusted tool
schemas, the newest user message, and the requested output budget before it
retains older conversation history. If the fixed input cannot fit, GAIA rejects
the request before inference with an actionable context-window error instead
of letting LM Studio return a generic request rejection. Tool-rich GAIA
profiles commonly require a loaded context larger than 8K. Configure the
model's context in LM Studio, for example:

```powershell
lms unload google/gemma-4-12b
lms load google/gemma-4-12b --context-length 16384 --identifier google/gemma-4-12b --yes
```

Model loading remains operator-owned. GAIA reads and enforces the resulting
context but does not unload or reload models automatically, so the same LM
Studio setting applies whether GAIA runs through `start:proxy`, Docker, or
Kubernetes.

LM Studio provides fallback tool formatting for models not trained natively
for tool use, so installed LLMs remain tool-capable. Native tool training is
still a model-quality distinction.

Inference uses `/v1/responses`, including ordered reasoning, message,
function-call, and function-call-output items. GAIA sends the complete bounded
canonical history on each turn and does not depend on LM Studio response state
or allow LM Studio to execute remote MCP tools. This keeps tool authorization
and `ToolExecutionContext` inside GAIA.

### Supported Behavior

Both local providers use the same provider-neutral GAIA path for:

- non-streaming and streaming text;
- trusted tool schemas, tool results, and correction turns;
- HTTP and `data:image/*` image inputs;
- reasoning events;
- JSON object output;
- temperature, output tokens, and top-p settings;
- cancellation, bounded timeouts, and one configurable transient retry.

The configured tool-call limit counts completed tool-execution turns, not model
requests. GAIA permits the final assistant completion after the last allowed
tool turn, but rejects another tool request before executing an additional side
effect. Streaming follows the same rule. Rejected HTTP response bodies are
released best-effort, and LM Studio accepts standard SSE `data:` lines while
also parsing a final event when the server closes without a trailing newline.

LM Studio Responses also receives frequency and presence penalties. Ollama's
native runtime options do not define equivalent controls, so GAIA rejects
nonzero values instead of silently ignoring or approximately translating them.
Ollama JSON mode uses native `format: "json"`. LM Studio Responses receives a
JSON-only instruction and GAIA validates the returned object because LM
Studio's documented grammar-backed JSON schema support currently applies to
Chat Completions, not Responses.

Trusted `ToolExecutionContext` remains server-owned and never enters model
messages, schemas, arguments, results, or logs. Required-complete calls reject
length-limited, empty, or unterminated output rather than returning partial
content.

Run the opt-in local acceptance suite while both servers are available:

```powershell
yarn workspace @gaia-framework/backend-core test:local-llm-providers
```

The defaults are `ollama/gemma4:12b` and
`lmstudio/google/gemma-4-12b`. Override them with
`OLLAMA_LIVE_TEST_MODEL` and `LMSTUDIO_LIVE_TEST_MODEL`. The suite exercises
the production provider classes and does not intentionally alter model
residency.

If discovery returns no models, verify that the provider is enabled, the root
URL is reachable, and authentication matches the local server. If inference
fails only for unloaded LM Studio models, enable JIT loading or load the model
manually. If a response is rejected as incomplete, raise that request's output
budget or reduce its input rather than disabling complete-output enforcement.
If LM Studio reports that the request exceeds the available context, increase
the loaded model context or reduce enabled tools. `LMSTUDIO_DEFAULT_CONTEXT_LENGTH`
controls only the conservative catalog value for unloaded models; it cannot
enlarge an already loaded model.

See the official [Ollama native chat
reference](https://docs.ollama.com/api/chat), [LM Studio Responses
reference](https://lmstudio.ai/docs/developer/openai-compat/responses), [LM
Studio endpoint comparison](https://lmstudio.ai/docs/developer/rest), [LM
Studio tool behavior](https://lmstudio.ai/docs/developer/openai-compat/tools),
and [LM Studio authentication
guide](https://lmstudio.ai/docs/developer/core/authentication).

## Adding A New LLM Provider

To add a new LLM provider, do the following:

1. Add a new provider adapter under
   `packages/backend-core/src/core/infrastructure/ai/llm/providers`.

2. Keep provider-neutral contracts in the domain/application layers and
   provider protocols in infrastructure.

## Deploying models through Azure Foundry

### Llama2 or Mistral

**Deploying Llama2:**

1. Setup a Deployment for Llama2 following the docs [here](https://learn.microsoft.com/en-us/azure/ai-studio/how-to/deploy-models-llama?tabs=azure-studio)

2. Configure the following project environment variables in .env for local and in the Azure App Service configuration:

    - `AZURE_LLAMA2_7B_ENDPOINT` pointing to the Llama2-7b endpoint
    - `AZURE_LLAMA2_7B_ENDPOINT_KEY` set to the key for the Llama2-7b endpoint
    - `AZURE_LLAMA2_70B_ENDPOINT` pointing to the Llama2-70b endpoint
    - `AZURE_LLAMA2_70B_ENDPOINT_KEY` set to the key for the Llama2-70b endpoint

**Deploying Mistral-large:**

1. Setup a Deployment for Mistral-large following the docs here: https://learn.microsoft.com/en-us/azure/ai-studio/how-to/deploy-models-mistral

2. Configure the following project environment variables in .env for local and in the Azure App Service configuration:

    - `AZURE_MISTRAL_LARGE_ENDPOINT` pointing to the Mistral-large endpoint
    - `AZURE_MISTRAL_LARGE_ENDPOINT_KEY` set to the key for the Mistral-large endpoint
