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

## Video generation

Enable the Alibaba videos provider above. The video endpoint uses the same workspace key and hostname. Availability depends on the model access granted to that workspace.

In **Media Library → Create video**, choose **Alibaba Cloud** and a video model, enter a prompt and optionally select saved media. Choose **Start/end frames** to anchor a shot, or use references to guide its subjects, motion and sound. Reference numbers follow selection order within each media type. **Generate soundtrack** controls the output audio independently of any uploaded audio reference.

| Models | Duration | References | Frames |
| --- | --- | --- | --- |
| `alibaba/wan3.0-video`, `alibaba/wan3.0-video-prime` | 2–30 seconds or automatic. Input video and output duration together must fit within 30 seconds. | 10 images, 5 video clips totaling 15 seconds and 5 audio clips totaling 15 seconds | Start, or start and end |
| `alibaba/happywan`, `alibaba/happywan-prime` | 2–45 seconds or automatic | 50 images, 10 video clips totaling 45 seconds and 10 audio clips totaling 45 seconds | Start, end, or both |

Both families support 480p, 720p and 1080p. Frame guidance and ordinary references are separate modes. Images use inline delivery with a combined 20 MiB limit. For clip references, install FFmpeg (including ffprobe) on the backend and configure public HTTPS signed media delivery. Localhost delivery works for text and inline images. GAIA checks media ownership before supplying a reference to Alibaba. With filesystem storage behind a public HTTPS deployment, set `PUBLIC_API_BASE_URL` to the externally reachable API base, for example `https://gaia.example/api/v1`. With object storage, Alibaba must be able to fetch the signed read URL until it has consumed the reference. The bucket can remain private.

Use JPEG, PNG or WebP for saved image references, MP4 or MOV for video, and WAV or MP3 for audio. Audio files can be up to 15 MB. Wan accepts video files up to 100 MB at 16 fps or higher. HappyWan accepts up to 200 MB at 24–60 fps with H.264 or HEVC video. Both accept video dimensions of 240–4096 pixels per side with an aspect ratio up to 8:1.

For example, post the following JSON to `/api/v1/videos` as an authenticated user to generate a two-second clip from a saved end frame:

```json
{
  "model": "alibaba/happywan",
  "prompt": "Pull back from the water and end on the boathouse.",
  "references": [{ "mediaId": "saved-boathouse-image", "role": "lastFrame" }],
  "duration": 2,
  "resolution": "480p",
  "audio": false
}
```

For an edit or extension, select a saved video and describe the change or direction in your prompt. In the API set `operation` to `edit` or `extend`. A one-direction HappyWan extension returns the new segment. Generated results are saved as new media. A provider job can continue after a client disconnects, so check the outcome before retrying.

[Wan 3.0 API](https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-api-reference) · [HappyWan API](https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-api-reference)

Long clips can take several minutes to render. GAIA waits up to one hour for a Wan or HappyWan task, including queue time. Stopping the local wait does not cancel a task already accepted by Alibaba.

In chat, enable the video generation tool and name the desired video model. For example, attach one saved image and ask “Use HappyWan to animate this image for six seconds.” When the tool receives one attached image and no explicit references, GAIA uses it as the start frame. For visual guidance instead, the tool can pass the saved media ID with the `reference` role. Multiple images need explicit IDs and roles. Clip references also need a provider-readable delivery URL. The chat model and video model can be from different providers.
