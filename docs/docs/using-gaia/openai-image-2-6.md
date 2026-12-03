---
title: OpenAI Images 2.6
---

# OpenAI Images 2.6

`openai/gpt-image-2.6-flare` and `openai/gpt-image-2.6-sunburst` use GAIA's existing
OpenAI image generation and byte-editing adapters. They are image models, not chat models.
Existing GPT Image, Muse Image and Google image models remain available.

The generation default remains `openai/gpt-image-2.5-flare`. The editing default remains
`openai/gpt-image-2.5-sunburst`. Select a 2.6 model explicitly or configure it as a local default;
GAIA never substitutes it automatically.

## Static images

Both 2.6 models support PNG, JPEG and WebP generation and editing through:

- `POST /api/v1/images` and `POST /api/v1/images/edits`
- `client.images.generateImage(...)` and `client.images.editImage(...)`
- the existing `generate_image` and approved `edit_image` tools

They support the existing quality, background, compression, count and static-size controls.
Static custom dimensions retain the GPT Image 2/2.5 policy: multiples of 16, maximum edge 3840,
maximum aspect ratio 3:1, and 655,360–8,294,400 pixels.

## Animated GIF output

GPT Image 2.6 can return a provider-native animated GIF when the OpenAI account has GIF-preview
access. GIF is an output encoding, not a new GAIA media type or tool.

```json
{
  "model": "openai/gpt-image-2.6-flare",
  "prompt": "A blue circle moves gently left and right on white in a seamless loop.",
  "numberOfImages": 1,
  "size": "auto",
  "quality": "low",
  "outputFormat": "gif",
  "frameCount": 9,
  "frameDurationMs": 200
}
```

`frameCount` is optional and accepts 2–16. `frameDurationMs` is optional and accepts
20–2000 milliseconds. Both fields require `outputFormat: "gif"` and a 2.6 model.
GIF rejects output compression. GAIA initially accepts `auto` or a listed preset size for GIF;
static custom-size rules are not reused for animation.

OpenAI GIF output is complete-file only. GAIA does not request streaming, partial images, masks or
custom output compression for GIF. A 403/404 or preview-access error is returned as a provider
access/model failure; GAIA does not silently request a static format instead.

## Validation, persistence and clients

GAIA bounds the encoded response, strictly decodes base64, verifies 2–16 GIF frames and their
aggregate decoded pixels, and returns the original provider bytes. Saved media retains `image/gif`,
the `.gif` extension, content hash, ownership and canonical `{ "type": "image", "mediaId": "..." }`
identity. Chat, modal and Library previews use the original animated file, and original download
validates both `GIF87a` and `GIF89a` signatures.

Animated GIF input editing is intentionally unsupported. The UI does not offer **Use for edit** for
GIFs, and the edit-input service continues to accept only PNG/JPEG/WebP. A saved GIF tool result is
described to the model by its media ID, file name, `image/gif` type, byte size, and a note that the
chat already shows it. GAIA withholds the pixel data rather than flattening the animation to its
first frame. GIF image parts in message history stay omitted from model input. A 2.6 edit can still
create a GIF from authorized still-image references.

Edit idempotency includes output format, frame count and frame duration. Reusing a key with different
animation settings returns a conflict without another provider call.

## Discovery and sources

`GET /api/v1/models?type=image` and `GET /api/v1/images/edits/capabilities` advertise the two models,
their output formats and animation limits when OpenAI is configured. Discovery does not prove
account access.

See the official [Flare model](https://developers.openai.com/api/docs/models/gpt-image-2.6-flare),
[Sunburst model](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst),
[image guide](https://developers.openai.com/api/docs/guides/image-generation),
[generation reference](https://developers.openai.com/api/reference/resources/images/methods/generate)
and [editing reference](https://developers.openai.com/api/reference/resources/images/methods/edit).
