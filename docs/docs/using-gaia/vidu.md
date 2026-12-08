# Vidu image and video generation

Use Q3 or Q4 for 720p video and Q2 for still images. For a source or Compose install, put the following video settings in `apps/backend/.env`.

```dotenv
VIDU_VIDEOS_PROVIDER_ENABLED=true
VIDU_API_KEY=your-vidu-api-key
VIDU_API_URL=https://api.vidu.com/ent/v2
```

Restart the backend and any separate workers after changing their environment. Vidu is disabled by default. Keep the API key on the server. The API URL shown is the default. To generate video in chat, also set `VIDEO_GENERATION_TOOL_ENABLED=true` and enable **Video Generation** in **Settings → Tools**.

| Model | GAIA model ID | Text to video (seconds) | First frame to video (seconds) |
| --- | --- | --- | --- |
| Q3 Pro | `vidu/viduq3-pro` | 1–16 | 1–16 |
| Q3 Turbo | `vidu/viduq3-turbo` | 1–16 | 1–16 |
| Q4 Preview | `vidu/viduq4-preview` | 5, 10 or 15 | 3–16 |

Vidu documents 3–16 seconds for Q4 Preview. Its 720p text endpoint generated clips at 5, 10 and 15 seconds and rejected 16. GAIA exposes the three verified durations in the video model catalog under `capabilities.durationSeconds.textToVideo.allowedValues`. The first-frame range follows the image-to-video API specification.

In chat, ask a tool-capable chat model to “Use Vidu Q3 Turbo to generate a video of a toy sailboat crossing a pond.” To animate an image, attach one PNG, JPEG or WebP and ask “Use Vidu Q4 Preview to animate this image. Keep the camera still and make the sail ripple.” The video model is an argument to `generate_video`. Use `get_video_models` to discover the models configured on your server.

In **Library → Create video**, choose **Vidu** and a model. On Q3, choose **Generate from text** or **Animate a start frame**. Q4 also offers reference images and start/end frames. For an opening frame, pick one saved image. The duration list follows the selected model and task. The result is saved in your Library.

Both the `generate_video` tool and `POST /api/v1/videos` accept an optional integer `duration` in seconds for Vidu. Omit it for a five-second clip, or ask in chat for a specific length, such as “Animate this image for 16 seconds using Vidu Q4 Preview.” Your Vidu balance must cover the selected model and task type.

API clients can pass one saved image owned by the caller in `references` with role `firstFrame`. Text-only requests accept `16:9` or `9:16`. For a first frame, omit the aspect ratio so the image determines the framing. Q3 requires a frame smaller than 10 MB with a long-to-short edge ratio below 4:1. The complete request with Base64-encoded media must fit within 20 MB.

GAIA polls the Vidu task and saves the completed MP4 in its configured media storage. Stopping a request also attempts provider cancellation if the task ID is known. A running task may still complete and incur charges.

## Reference images for video

With Q4 Preview, select up to four saved images in the Library or pass their media IDs to `generate_video` with role `reference`. Keep them in prompt order. To animate a specific opening image instead, use `firstFrame`. For Q4 start/end animation, choose **Start/end frames** or provide both `firstFrame` and `lastFrame`. GAIA sends the opening image first even if the saved IDs arrive in reverse order. Use two images with matching dimensions, such as 1280×720. Q3 Pro and Turbo accept only an opening image in GAIA.

## Still images

Enable `VIDU_IMAGES_PROVIDER_ENABLED=true` to register `vidu/viduq2` with the same server-side API key. The video and image provider switches are independent.

- For image generation in chat, set `IMAGE_GENERATION_TOOL_ENABLED=true`, enable **Image Generation** in **Settings → Tools**, and ask GAIA to use Vidu Q2.
- For editing, set `IMAGE_EDITING_ENABLED=true`. To use **Use for edit** in chat, also set `IMAGE_EDITING_TOOL_ENABLED=true`, enable **Image Editing** in **Settings → Tools**, and select Vidu Q2 as the editor.

The editor accepts unmasked PNG, JPEG, and WebP references. The server's configured editing limit applies up to Vidu's seven-image maximum. Q2 returns one 1080p PNG and accepts a prompt up to 2,000 characters. See [GAIA image editing](./image-editing.md) for the editing workflow and API.

[Vidu Q2 image API](https://platform.vidu.com/docs/api-reference/image-generation) · [Q4 reference images](https://platform.vidu.com/docs/api-reference/video-models/vidu-q4-preview/reference-to-video)

[Vidu Q3 text-to-video](https://platform.vidu.com/docs/api-reference/video-models/vidu-q3/text-to-video) · [Vidu Q4 text-to-video](https://platform.vidu.com/docs/api-reference/video-models/vidu-q4-preview/text-to-video) · [Vidu Q4 image-to-video](https://platform.vidu.com/docs/api-reference/video-models/vidu-q4-preview/image-to-video)
