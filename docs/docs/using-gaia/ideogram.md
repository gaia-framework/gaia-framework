---
title: Ideogram
---

Ideogram routes native, OpenAI, and Google image models and partner video models through its API. Set `IDEOGRAM_API_KEY` in the backend environment and optionally set `IDEOGRAM_API_URL`. The default is `https://api.ideogram.ai`. [API overview](https://developer.ideogram.ai/ideogram-api/api-overview)

Set `IDEOGRAM_IMAGES_PROVIDER_ENABLED=true` for images and `IDEOGRAM_VIDEOS_PROVIDER_ENABLED=true` for videos. Both are off by default. Set `IMAGE_EDITING_ENABLED=true` to modify saved images or prepare editable layers. Chat tools also need their respective image generation, image editing, or video generation tool enabled and available in the conversation.

## Images

In **Media Library → Create image**, choose an Ideogram model. In chat, use its provider-qualified ID, for example `ideogram/ideogram-4-6` or `ideogram/gpt-image-2-5-flare`, with the image generation tool. Ideogram also routes GPT Image 2, Nano Banana 2, 2.1, and Pro, and offers Ideogram 4.5, 4.0, 3.0, 2.0, 2a and the 4.0 and 3.0 transparent models, P-Image Ideogram, and Z-Image. Use the size, quality and background controls offered by the selected model. GAIA saves PNGs in the Library.

Choose **Use for edit** to transform a saved image. Precise Edit uses the source dimensions within Ideogram’s model limits. Paint an area when the chosen model supports a mask. A model may change pixels near the selection boundary. Compare the result with the source if the exact surroundings matter.

Choose **Upscale a saved image** for 2×, 4× or 8× Topaz upscaling, or **Remove background** for a transparent cutout. These are Ideogram account operations with their own limits. Uploading references or editing an existing image sends the selected media to Ideogram. Ideogram may retain uploaded sources for some endpoints. [Model guide](https://developer.ideogram.ai/ideogram-api/models)

## Editable layers

Open **Media Library → Edit layers** on a saved, single-frame PNG, JPEG or WebP, including an upload or an image from another provider. GAIA applies the configured image editing limits. The default input limit is 10 MiB. Select a layer model before sending the image. Preparing layers can incur a provider charge.

- **Ideogram 4.6** separates artwork and the background. Leave the instructions empty for automatic separation, or describe what should move together, such as “Keep the boat and its reflection together.” Turn off **Make detected text editable** to leave lettering in the artwork.
- **Ideogram 3.0** extracts text over one background. Use it when you only need to change lettering.
- **Nano Banana 3** images still open with their original Gemini or Vertex route by default. Selecting Ideogram explicitly sends a copy to that provider.

For chat, enable `IMAGE_EDITING_TOOL_ENABLED=true` on the server. In the web app, go to **Settings → Tools**, search for `layerize_image`, and turn it on. Assistants with a tool allowlist need the same function. Enabling `edit_image` alone only enables ordinary edits.

Use a chat model that supports tools. Attach an image or identify an image already in the conversation, then ask GAIA to separate its layers. Review and approve the request before GAIA sends the image for extraction. Choose **Open layers** on the result to reuse the prepared document without another provider call. Access requires the original image and the same GAIA account.

Select or drag a layer, link layers to move them together, or edit detected text and its color. Compare with the original, save the changes on the current device, or export PNG or SVG. No edits overwrite the original. GAIA embeds the artwork and uses local fonts. Reconstructed lettering, curved text, effects and lighting may differ from the original. Some text can remain in the artwork. There is no automatic scene relighting. Documents are limited to 18 MiB and 6,000 SVG elements. Each line of editable text counts as one element.

See [Ideogram 4.6 Layerize](https://developer.ideogram.ai/v2/api-reference/images/layerize/ideogram-4-6) and [Ideogram 3.0 text extraction](https://developer.ideogram.ai/v2/api-reference/images/layerize/ideogram-3).

## Video

In **Media Library → Create video**, select an Ideogram route for Seedance 2.5, Seedance 2.0, Kling 4.0, Kling v3 Standard, or MiniMax H3. The picker shows the model’s duration, resolution, frame and guidance options. In chat, ask for one of the Ideogram models listed by the video model tool. The backend polls the submitted generation and saves the MP4 when it is ready. Closing the dialog or cancelling a run stops local waiting. A submission can still complete and be billed by Ideogram. [Video guide](https://developer.ideogram.ai/ideogram-api/video)
