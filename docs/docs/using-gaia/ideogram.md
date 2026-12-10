---
title: Ideogram
---

Ideogram routes native, OpenAI, and Google image models and partner video models through its API. Set `IDEOGRAM_API_KEY` in the backend environment and optionally set `IDEOGRAM_API_URL`. The default is `https://api.ideogram.ai`. [API overview](https://developer.ideogram.ai/ideogram-api/api-overview)

Set `IDEOGRAM_IMAGES_PROVIDER_ENABLED=true` for images and `IDEOGRAM_VIDEOS_PROVIDER_ENABLED=true` for videos. Both are off by default. Set `IMAGE_EDITING_ENABLED=true` to modify saved images or prepare editable text. Chat tools also need their respective image generation, image editing, or video generation tool enabled and available in the conversation.

## Images

In **Media Library → Create image**, choose an Ideogram model. In chat, use its provider-qualified ID, for example `ideogram/ideogram-4-6` or `ideogram/gpt-image-2-5-flare`, with the image generation tool. Ideogram also routes GPT Image 2, Nano Banana 2, 2.1, and Pro, and offers Ideogram 4.5, 4.0, 3.0, 2.0, 2a and the 4.0 and 3.0 transparent models, P-Image Ideogram, and Z-Image. Use the size, quality and background controls offered by the selected model. GAIA saves PNGs in the Library.

Choose **Use for edit** to transform a saved image. Precise Edit uses the source dimensions within Ideogram’s model limits. Paint an area when the chosen model supports a mask. A model may change pixels near the selection boundary. Compare the result with the source if the exact surroundings matter.

Choose **Upscale a saved image** for 2×, 4× or 8× Topaz upscaling, or **Remove background** for a transparent cutout. These are Ideogram account operations with their own limits. To change existing text, open **Edit layers** on a saved Ideogram image. Ideogram prepares a background and editable text blocks, which you can adjust and export in GAIA. Font matches depend on the fonts installed in the browser. Ideogram can leave traces of the original lettering in the background. Objects and lighting stay in the background image. Uploading reference images or editing an existing image sends the selected media to Ideogram. Ideogram may retain the uploaded source for some endpoints. [Model guide](https://developer.ideogram.ai/ideogram-api/models)

## Video

In **Media Library → Create video**, select an Ideogram route for Seedance 2.5, Seedance 2.0, Kling 4.0, Kling v3 Standard, or MiniMax H3. The picker shows the model’s duration, resolution, frame and guidance options. In chat, ask for one of the Ideogram models listed by the video model tool. The backend polls the submitted generation and saves the MP4 when it is ready. Closing the dialog or cancelling a run stops local waiting. A submission can still complete and be billed by Ideogram. [Video guide](https://developer.ideogram.ai/ideogram-api/video)
