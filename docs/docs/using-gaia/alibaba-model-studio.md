---
title: Alibaba Cloud Model Studio
---

# Alibaba Cloud Model Studio

Copy the **OpenAI Compatible Endpoint** and the API key for the same workspace from Model Studio. Keep the full path ending in `/compatible-mode/v1`. Use your region and workspace ID in place of the example below. GAIA calls hosted model IDs directly without deployment aliases.

```dotenv
ALIBABA_CLOUD_API_URL=https://YOUR-WORKSPACE.us-east-1.maas.aliyuncs.com/compatible-mode/v1
ALIBABA_CLOUD_API_KEY=
ALIBABA_CLOUD_LLM_PROVIDER_ENABLED=true
ALIBABA_CLOUD_IMAGES_PROVIDER_ENABLED=true
ALIBABA_CLOUD_VIDEOS_PROVIDER_ENABLED=true
```

Enable the capabilities you use. Each of `ai.llm.providers.alibaba`, `ai.images.providers.alibaba`, and `ai.videos.providers.alibaba` accepts a separate `baseUrl`, `apiKey`, and `enabled` override. This allows video and chat to use different regional workspaces.

| Capability | Selection | Upstream API |
| --- | --- | --- |
| Chat and function tools | Choose a supported Qwen model in the chat picker. GAIA filters the workspace's model list to supported Responses models and refreshes it every five minutes. | `GET /models`, `POST /responses` |
| Image generation | Select `alibaba/qwen-image-3.0` for one PNG. | `POST /images/generations` |
| Reference editing | Enable `IMAGE_EDITING_ENABLED` and supply up to three JPEG, PNG or WebP images to Qwen Image 3.0. Painted masks require a different editor. | The image generation endpoint with the `image` field |
| Text to video | Select `alibaba/happyhorse-1.1-t2v` for a five-second 720p clip. Availability depends on workspace entitlement. | GAIA submits one DashScope task under `/api/v1` on the same host, polls its ID, and saves the resulting MP4 in GAIA media storage. |

GAIA supplies chat history and sets `store: false`. Reopening a chat reads GAIA's saved messages. Alibaba's retrieve-response API requires upstream storage. Enable `IMAGE_GENERATION_TOOL_ENABLED`, `IMAGE_EDITING_TOOL_ENABLED`, or `VIDEO_GENERATION_TOOL_ENABLED` to offer the respective tools in chat.

[Alibaba Responses](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/qwen-api-via-openai-responses) · [Qwen image API](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/qwen-image-generation-and-editing-api-reference) · [HappyHorse video API](https://docs.modelstudio.console.alibabacloud.com/en/model-studio/happyhorse-text-to-video-api-reference)
