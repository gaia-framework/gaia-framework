---
title: FLUX 3.1 Video
---

Enable Black Forest Labs video in the backend environment and restart the backend.

```dotenv
BLACKFORESTLABS_VIDEOS_PROVIDER_ENABLED=true
BLACKFORESTLABS_API_KEY=<your-bfl-key>
```

Enable `VIDEO_GENERATION_TOOL_ENABLED=true` if you also want to generate videos from chat.

In **Library → Create video**, select **Black Forest Labs → FLUX 3.1 Video**. In chat, ask GAIA to use the `generate_video` tool with model `blackforestlabs/flux-3.1-video`. If you attach a single image in chat and omit explicit references, GAIA uses the image as the start frame.

| Task | Inputs |
| --- | --- |
| Generate from text | Describe the clip and soundtrack in the prompt. |
| Generate from references | Select up to eight saved images, video clips, and audio tracks in total. Refer to them by type and order, such as “Image 1,” “Video 1,” and “Audio 1.” |
| Animate a start frame | Select one saved image. FLUX starts the clip from that image. |
| Edit video | Select a saved video and describe what to change and what to keep. Add references for the desired subject, style, or audio. The source stays in your library. |

**Fast** and **Quality** are available for all four tasks. Choose automatic duration or 5–20 seconds. FLUX can render at HD, Full HD, QHD, and UHD. Dimensions vary by aspect ratio and can differ slightly from broadcast sizes. Output is MP4 with synchronized audio.

Each image or audio file can be up to 20 MB and each video up to 50 MB. GAIA accepts up to 64 MiB of reference media combined. GAIA sends references inline, which also works on a local install. Clip inputs use MP4, MOV, WAV, or MP3 with `ffprobe` available on the backend. BFL uses the first 20 seconds of each video or audio reference. Long or numerous references can exceed BFL’s request budget. Shorten the output or reduce the reference set if that happens.

GAIA waits up to 30 minutes for FLUX to return a result. By default, GAIA allows up to 256 MiB for generated UHD video and up to 128 MiB at other FLUX resolutions. These limits apply to both Create video and chat. No change to the media input limit is required.

[FLUX 3.1 Video documentation](https://docs.bfl.ai/flux_3_1/flux31_video_overview)
