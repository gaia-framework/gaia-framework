---
title: Sand AI
---

Sand AI MAGI-2 generates 1080p videos from a prompt and optional saved reference images. Enable it with `SAND_AI_VIDEOS_PROVIDER_ENABLED=true` and set `SAND_AI_API_KEY` on the backend. `SAND_AI_API_URL` defaults to `https://api.sand.ai`. An existing native URL ending in `/v2` also works.

In the **Media Library**, open **Create video** and choose **Sand AI** and **MAGI-2**. Enter a prompt and optionally add up to 10 saved images for guidance, subject to the GAIA combined upload limit. Set the duration, aspect ratio, and whether to generate a soundtrack. GAIA sends the prompt and the selected images to the Sand AI account configured on the backend.

In chat, enable `generate_video` and ask it to use `sand-ai/magi-2`. If the current message has one attached image, GAIA uses it as guidance when the tool does not specify any references.

GAIA uses the native Sand API for prompt and image guidance. The Ark compatibility API has separate frame controls. Video and audio reference clips are outside this integration.

GAIA polls the generation and saves the finished video in the Media Library. Stopping the local wait can leave a submitted task active at Sand AI. Check the provider before starting a replacement. See the [Sand AI quickstart](https://platform.sand.ai/docs/get-started/) and [model pricing](https://platform.sand.ai/docs/model-pricing/).
