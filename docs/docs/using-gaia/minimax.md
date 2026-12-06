---
title: MiniMax
---

# MiniMax

GAIA can use MiniMax for chat, image editing and generation, video generation, transcription, and text to speech. Each capability is disabled by default. Configure the backend with a MiniMax API key that has inference access and enable the capabilities you intend to use.

```dotenv
MINIMAX_API_KEY=your-minimax-api-key
MINIMAX_API_URL=https://api.minimax.io/v1
MINIMAX_LLM_PROVIDER_ENABLED=true
MINIMAX_IMAGES_PROVIDER_ENABLED=true
MINIMAX_VIDEOS_PROVIDER_ENABLED=true
MINIMAX_SPEECH_PROVIDER_ENABLED=true
```

Add these settings to `apps/backend/.env` for a source or Compose install, then restart the backend and any separate workers. The API URL shown is the default. An authenticated model or voice list can load even when the account has insufficient inference credit. MiniMax reports this as status code `1008`.

## Chat

Select **MiniMax** in the model picker. GAIA queries `GET /v1/models` and offers the supported Responses models present in your account's catalog. These include `MiniMax-M4`, `MiniMax-M3.1-Flash`, and `MiniMax-M3`. Use the complete GAIA ID, such as `minimax/MiniMax-M4`, when setting a default model or creating a Run through the SDK. MiniMax also lists older IDs that its Responses endpoint no longer serves.

Chat uses the OpenAI SDK's Responses interface. GAIA manages conversation history and approval for its tools. You can attach an image to a compatible model or switch between MiniMax and other providers in the same conversation. [MiniMax Responses API](https://platform.minimax.io/docs/api-reference/responses-create) · [Model discovery](https://platform.minimax.io/docs/api-reference/models/openai/list-models)

## Images and video

Enable the image provider to generate images with `minimax/MiniMax-H3-Image` or `minimax/MiniMax-H3-Image-Highspeed`. Both models support PNG, JPEG, and WebP output. [MiniMax image generation](https://platform.minimax.io/docs/guides/image-generation)

For whole-image editing, also set `IMAGE_EDITING_ENABLED=true`. To edit in chat, set `IMAGE_EDITING_TOOL_ENABLED=true` on the backend and enable **Image Editing** in **Settings → Tools**. Select **Use for edit** on a saved image and name the MiniMax editor in your prompt. You can reference up to four saved PNG, JPEG, or WebP images, subject to the operator's configured limits. Operators can set the default editor under `ai.images.editing.defaultModel`. [GAIA image editing](./image-editing.md)

Enable the video provider to use H3, H3-Highspeed, or H3-Lite. GAIA requests a four-second clip at 768p. For a text prompt, choose landscape (16:9) or portrait (9:16). You can also guide a clip with saved reference images or use a first frame and an optional last frame. Frame-guided clips take their aspect ratio from the input. GAIA retrieves the finished video after the upstream job completes. If you cancel after submission, MiniMax may finish the job and charge for it. [MiniMax video generation](https://platform.minimax.io/docs/guides/video-generation)

## Speech

In **Speech → Transcription**, open the **File** tab, select MiniMax ASR, and upload a recording. Choose **Show when complete** for the final transcript or **Show text as it processes** for incremental text. Both modes accept a recorded file. Timestamps and speaker labels are available with completed-file transcription. [GAIA transcription](./transcription.md) · [MiniMax speech to text](https://platform.minimax.io/docs/guides/speech-to-text)

In **Settings → Speech**, choose a MiniMax text-to-speech model and system voice, then select **Test Voice**. GAIA supports the Turbo and HD versions of the Speech 2.8, 2.6, and 02 models. [GAIA speech](./speech.mdx) · [MiniMax system voices](https://platform.minimax.io/docs/faq/system-voice-id)

### Personal voices

To offer voice cloning, enable both `MINIMAX_SPEECH_PROVIDER_ENABLED=true` and `ENABLE_VOICE_CLONING=true`. In **Speech → My voices**, create a voice, choose MiniMax, and supply one clear recording of 10 seconds to 5 minutes. Confirm you have the speaker's permission. The default GAIA upload limit is 10 MiB per sample, and your operator can set a lower limit.

The voice belongs to the signed-in GAIA account that created it. That user can preview it, use it for synthesis, and delete it from **My voices**. GAIA requests deletion of the temporary source upload after cloning. MiniMax applies its own retention policy to unused clones. [MiniMax voice cloning](https://platform.minimax.io/docs/guides/speech-voice-clone)

GAIA removes your entry from **My voices** when MiniMax confirms deletion or reports that the voice ID no longer exists. Other failures leave the entry available for retry. MiniMax’s catalog lists cloned voices only after their first successful synthesis. [MiniMax Delete Voice](https://platform.minimax.io/docs/api-reference/voice-management-delete) · [MiniMax error codes](https://platform.minimax.io/docs/api-reference/errorcode) · [MiniMax Get Voice](https://platform.minimax.io/docs/api-reference/voice-management-get)
