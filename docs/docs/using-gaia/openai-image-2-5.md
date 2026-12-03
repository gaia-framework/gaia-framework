---
title: OpenAI Images 2.5
---

# OpenAI Images 2.5

`openai/gpt-image-2.5-flare` and `openai/gpt-image-2.5-sunburst` support generation and
byte-based editing through GAIA's existing Images API, SDK and authorized function tools.
They are not general chat models. GPT Image 2, older generation models and Muse Image remain
available. Nano Banana Lite, 2 and Pro retain their native Google conversational image path;
they receive neither `edit_image` nor an automatic editor fallback.

## Defaults and discovery

```yaml
ai:
  images:
    defaultModel: openai/gpt-image-2.5-flare
    editing:
      enabled: true
      defaultModel: openai/gpt-image-2.5-sunburst
tools:
  capabilities:
    imageGeneration:
      enabled: true
    imageEditing:
      enabled: true
```

`IMAGE_GENERATION_DEFAULT_MODEL` sets the shared HTTP/generation-tool default.
`IMAGE_EDITING_DEFAULT_MODEL` sets the editing default. Explicit local configuration and
per-request choices take precedence; the existing local GPT Image 2 editing override is preserved.
Generation and editing permissions remain separate. Editing requires approval in Runs.
OpenAI uses the existing explicitly configured, enabled OpenAI provider credentials.
No model substitution, SDK upgrade or credential fallback is performed.

`GET /api/v1/models?type=image` returns generation capabilities;
`GET /api/v1/images/edits/capabilities` returns editors, effective default and resource limits.
Capabilities report supported controls, preset sizes and custom-size limits per model.
Discovery confirms configuration, not account access.

## HTTP, SDK and tools

Use `POST /api/v1/images`, `client.images.generateImage(...)` or `generate_image` for generation.
Use `POST /api/v1/images/edits`, `client.images.editImage(...)` or `edit_image` for editing.
Existing response shapes, authentication, cookie origin/CSRF and cancellation contracts remain intact.

Both 2.5 models accept these optional fields:

| Field | Supported values |
| --- | --- |
| `quality` | `auto`, `low`, `medium`, `high`, `xhigh`, `max` |
| `background` | `auto`, `opaque`, `transparent` |
| `outputFormat` | `png` (default), `jpeg`, `webp` |
| `outputCompression` | Integer 0–100, only with explicit JPEG or WebP |
| `size` | `auto`, existing presets, or valid `WIDTHxHEIGHT` |

Transparency requires PNG or WebP. Older GPT Image models retain `auto`/`low`/`medium`/`high`
quality; unsupported controls on Meta or legacy models fail validation rather than being ignored.
Custom dimensions for GPT Image 2 and 2.5 must be multiples of 16, with each edge at most 3840,
aspect ratio at most 3:1, and 655,360–8,294,400 pixels. OpenAI labels sizes above 2560×1440
experimental. Meta size presets remain aspect-ratio requests, not exact dimensions.

```json
{
  "prompt": "A simple blue triangle on a transparent background",
  "model": "openai/gpt-image-2.5-flare",
  "numberOfImages": 1,
  "size": "1536x864",
  "quality": "xhigh",
  "background": "transparent",
  "outputFormat": "webp",
  "outputCompression": 80
}
```

For edits add ordered `inputMediaIds` containing authorized GAIA media IDs, and send an
`Idempotency-Key` header (SDK option `idempotencyKey`). No provider continuation IDs, Files API
uploads or provider-URL source references are used. Original media remains unchanged.
The new controls are included in normalized editing fingerprints: changing meaningful output
settings with an existing key is a 409. Omitting controls or explicitly selecting legacy-equivalent
defaults preserves legacy replay compatibility. Do not create a fresh key to retry an uncertain edit.

The UI continues to use the existing image results, **Use for edit**, approval and download controls.
Output settings can be specified in a tool request; this is not a new painting/settings panel.
Completed generation and editing outputs appear once directly below their tool card as
**Generated image(s)** or **Edited image(s)**, without waiting for assistant text. Arguments and
sanitized results remain in expandable details without duplicate previews. GAIA resolves saved media
itself; the assistant does not need to repeat an image URL. **Use for edit** attaches the selected
image without switching chat models or enabling tools. Neither model is added to the chat-model picker.

## Integrity and limits

The adapter verifies counts, full pixel decoding, format and bounded dimensions before persistence.
It preserves PNG/JPEG/WebP bytes instead of transcoding every output to PNG, with matching MIME,
extensions and filenames. Incomplete or malformed batches fail as a batch, not partial success.
Provider responses are capped at 64 MB, individual encoded outputs at 20 MB, decoded images at
16 megapixels, and generation at 180 seconds including response-body consumption.
Editing retains its configured deadline bounded by the Run, four sources/outputs, 10 MiB per source,
25 MiB aggregate input, two concurrent edits per instance, ownership checks and durable claims.
Higher generation counts can fail the aggregate response ceiling for large outputs.

Automatic provider retries are disabled. Errors distinguish invalid options, access/authentication,
quota, timeout, cancellation and unconfirmed outcomes without exposing prompts or bytes. A cancelled
or timed-out upstream request may still incur provider work or charges. Images endpoints have their
own retention policies; this integration does not promise zero provider-side retention.
Masks, painting controls, progressive previews, Responses-hosted image tools and ChatGPT's image
workspace are outside this release.

## Provider references

Verified against the [announcement](https://openai.com/index/introducing-chatgpt-images-2-5/),
[image guide](https://developers.openai.com/api/docs/guides/image-generation),
[generation reference](https://developers.openai.com/api/reference/resources/images/methods/generate)
and [editing reference](https://developers.openai.com/api/reference/resources/images/methods/edit).
Costs vary by quality, dimensions and model; consult [current pricing](https://developers.openai.com/api/docs/pricing#image-generation).

