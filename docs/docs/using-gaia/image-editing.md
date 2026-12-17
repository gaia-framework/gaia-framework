---
title: Image editing
---

# Image editing

GAIA supports two deliberately separate workflows. Both retain GAIA-owned image bytes and media IDs;
neither requires provider generation IDs or an external image registry.

| Selected chat model | Editing workflow |
| --- | --- |
| Nano Banana Lite (`google/gemini-3.1-flash-lite-image`) | Native Google conversational images |
| Nano Banana 2 (`google/gemini-3.1-flash-image`) | Native Google conversational images |
| [Nano Banana 3](./nano-banana-3.md) | Google AI or global Vertex AI, including painted edits |
| Nano Banana 2.1 (`google/gemini-nano-banana-2.1`) | Native Google conversational images |
| Nano Banana Pro (`google/gemini-3-pro-image` or `vertex/gemini-3-pro-image`) | Native conversational images on Google AI or Vertex AI (global) |
| A function-tool/approval-capable chat model, such as GPT 5.4 or Muse Spark 1.3 | Separately enabled and approved `edit_image` function |

Nano Banana keeps its existing user/assistant image conversation. GAIA removes `edit_image` from its
execution tools and context-token budget and does not add editing-reference labels to its input.
Selecting an image, changing models, reopening a conversation or resuming an approval does not
override that boundary. A native failure stays a native failure: there is no silent editor fallback.

## In chat

1. Use **Use for edit** beneath a saved assistant image, a completed tool image result, or in Library. It adds a
   reference to the composer, not a new upload, model selection or immediate API request.
2. Describe the change and send the message. The default limit is four references. The server, editor and chat model can each limit the selection.
3. With Nano Banana selected, continue editing naturally. No editing-tool permission is required.
4. With a tool-capable chat model, enable **Image Editing (`edit_image`)** in **Settings → Tools**,
   choose the editor in your request, and review its approval before continuing. The web composer
   sends your enabled-tool preferences explicitly; configuring an assistant alone does not override
   an off preference in this interface.

Ordinary user-image attachments do not show **Use for edit**, including after refreshing or sending
an image selected for editing. Assistant images require a saved GAIA media ID before the action appears;
the action is not restricted to editing conversations or an enabled editing tool. To edit an uploaded
image, select it from Library or attach it with your edit request.

The compact selection tray shows the selected model's native-editing capability or checks the server's
editing catalog/tool availability and your `edit_image` preference. An off preference links directly
to **Settings → Tools**, keeping the image and draft in place. Server-unavailable and failed-check
states are distinct from off. Selection never enables permissions, changes the model or immediately
generates an image. Send remains available for ordinary image questions. Configured capability does
not guarantee provider access, model tool choice or output quality.

For example: “Use `edit_image` with `meta/muse-image-1.0` on the attached image. Make the circle green
and keep everything else unchanged.” For OpenAI, request `openai/gpt-image-2` instead. The chat model
and the editing model are independent; Muse Image is **not** registered as a general chat model.

For Requesty, enable the [Requesty image provider](../core-concepts/llms.md#requesty-images) and name the route when describing a whole-image edit, for example `requesty/azure/mai-image-2.5`. The editor receives the selected GAIA image and the edit instruction.

For MiniMax, name either H3 Image editor in your request for a whole-image edit. Add the source image first and describe how the editor should use any additional references. [MiniMax setup](./minimax.md#images-and-video)

For FLUX 3.1, choose **Use for edit** on a saved photo, then ask “Use FLUX 3.1 to paint the boathouse blue and keep the lake unchanged.” Approve the edit when prompted. When supplying multiple references, put the photo to edit first and describe how to use each additional image.

Completed edit images appear with download and **Use for edit** controls. Originals remain unchanged;
new images are saved in Library and completed tool results. A later Run can reuse those saved bytes,
including an image created by another provider. Very old references trimmed out of the current Run
must be attached again. GAIA does not infer source IDs from arbitrary URLs or assistant prose.

### Select an area to edit

Attach a saved image with **Use for edit**, then choose **Select area** beside its thumbnail.
Paint over the part you want to change. Use **Erase** or **Undo** to refine the selection.

![The Select area dialog with a patch of boathouse siding highlighted in blue.](./images/painted-selection.webp)

Point at a detail and scroll up to zoom in or down to zoom out. Ctrl + scroll works too.
Hold the right mouse button and drag to pan while using **Brush** or **Erase**. You can also choose **Pan** and drag with the left button.
Toggle the eye button to compare the selection with the original.
On a touch screen, use two fingers to zoom and pan.
With the canvas focused, arrow keys move the brush, Shift moves it farther, and Space paints.

Choose **Use selection** to return to your draft. You can choose the image editor for this selection,
describe the edit, and send the message. The sent image shows the area you selected.
Open the sent image and toggle **Show painted selection** to compare it with the original.
For example, to turn a boathouse and its reflection navy blue, brush over both the siding and its reflection in the lake.
You can reopen or remove the selection before sending. The selection belongs to the first source
image. Additional references can guide the edit. The normal tool approval flow still applies.

FLUX 3.1 preserves pixels outside the painted region when the output matches the source.
OpenAI GPT Image models use the selected area as guidance and may also change details elsewhere in the image.
Painted edits use static output. The editor lists available models based on server capabilities.
See [BFL painted masks](https://docs.bfl.ai/flux_3_1/flux31_image_edit#painted-masks) and
[OpenAI masked image edits](https://developers.openai.com/api/docs/guides/image-generation#edit-an-image-using-a-mask).

## Configuration and permission

The feature and tool are independently disabled in tracked configuration. Enabling image generation
does not grant image-editing permission to generation-only assistants.

```yaml
ai:
  images:
    editing:
      enabled: true
      defaultModel: openai/gpt-image-2.5-sunburst
      maxInputImages: 4
      maxOutputImages: 4
      maxInputBytes: 10485760
      maxTotalInputBytes: 26214400
      maxInputPixels: 16822272
      concurrency: 2
      timeoutMs: 180000
tools:
  capabilities:
    imageEditing:
      enabled: true
```

The environment switches are `IMAGE_EDITING_ENABLED`, `IMAGE_EDITING_TOOL_ENABLED`, and
`IMAGE_EDITING_DEFAULT_MODEL`. Use ignored local configuration for local overrides; never commit
credentials. OpenAI uses the existing enabled `ai.llm.providers.openai` credentials. Meta uses the
existing enabled `ai.images.providers.meta` credentials. For FLUX 3.1, set `BLACKFORESTLABS_PROVIDER_ENABLED=true` and `BLACKFORESTLABS_API_KEY`. To select it as the default editor, set `IMAGE_EDITING_DEFAULT_MODEL=bfl/flux-3.1-image`. No SDK upgrade or default chat-model change
is needed. Discovery lists configured editors, not a guarantee of upstream account access.

The editing catalog contains `openai/gpt-image-2.6-flare`, `openai/gpt-image-2.6-sunburst`,
`openai/gpt-image-2.5-flare`, `openai/gpt-image-2.5-sunburst`, `openai/gpt-image-2` and
`meta/muse-image-1.0`, [`meta/muse-image-2.0`](meta-providers.md#muse-image) and `bfl/flux-3.1-image`. GPT Image 2.5 Sunburst is still the fallback editing default;
an explicit configuration (including an existing GPT Image 2 choice) takes precedence. An unavailable explicit or
default editor fails clearly; GAIA never substitutes another model or credentials. The tool also
requires a chat provider with GAIA's existing durable approval support. Each edit requires approval;
the user's direct authenticated API request is itself the editing instruction.

## Authenticated API and SDK

`GET /api/v1/images/edits/capabilities` returns the effective enable flag, default model, configured
editor catalog, per-model output capabilities and limits. `POST /api/v1/images` and `generate_image`
share `ai.images.defaultModel` (environment `IMAGE_GENERATION_DEFAULT_MODEL`), defaulting to Flare.
See [OpenAI Images 2.5 controls](openai-image-2-5.md) and
[OpenAI Images 2.6 static/GIF output](openai-image-2-6.md).

```http
POST /api/v1/images/edits
Content-Type: application/json
Idempotency-Key: my-one-logical-edit-001
```

```json
{
  "inputMediaIds": ["YOUR_GAIA_MEDIA_ID"],
  "prompt": "Change the circle to blue; preserve the white background.",
  "model": "openai/gpt-image-2",
  "numberOfImages": 1,
  "size": "auto"
}
```

Apply the existing authentication and, for cookie sessions, origin/CSRF requirements. Identity and
Run/conversation scope come from trusted server context, not extra request fields. Direct API inputs
must belong to the authenticated user; tool inputs must additionally be in the authorized Run's
retained conversation/attachments or its completed tool results. Unknown fields are rejected.

```ts
const cancellation = new AbortController();
const capabilities = await client.images.getEditingCapabilities();
const result = await client.images.editImage({
  inputMediaIds: [savedImage.mediaId],
  prompt: 'Make the circle blue.',
  model: 'meta/muse-image-1.0',
}, { idempotencyKey: crypto.randomUUID(), signal: cancellation.signal });
// result: { operationId, model, images: [{ type: 'image', mediaId }] }
// Resolve returned media IDs through the existing Media client for delivery/download.
```

For a painted region, first upload an opaque, single-frame grayscale PNG with the source image's displayed dimensions.
White pixels select the area to edit, black pixels protect it and gray values soften the edge. Choose an editor whose
`supportsMask` capability is `true` and select a static output format.

```ts
const source = savedImage.mediaId;
const { mediaId: maskMediaId } = await client.images.uploadEditMask(source, maskPngDataUrl);
const result = await client.images.editImage({
  inputMediaIds: [source],
  prompt: 'Replace the painted door with a blue door.',
  model: 'bfl/flux-3.1-image',
  maskMediaId,
}, { idempotencyKey: crypto.randomUUID() });
```

The upload uses `POST /api/v1/images/edits/masks` with `{ maskSourceMediaId, dataUrl }` and returns `{ mediaId }`.
GAIA stores masks privately outside the Library and checks source ownership and content on each edit. For a chat Run,
attach the source as the first image in the triggering message and supply `imageEditSelection: { model, maskSourceMediaId, maskMediaId }`
on the Run request. The stored selection and exact tool arguments are bound to the approval.
When reading the conversation, the original user image includes an optional `editSelection` with
`maskMediaId`, `maskUrl`, and `maskUrlExpiresAt`. The mask is retained with the message. Clients can
fetch the original mask bytes through the authenticated image download, including after its display URL expires.

Reuse the **same** key and request when checking/retrying the same logical edit. A completed duplicate
returns the saved result without another provider call. Changed input with the same key is a 409
conflict. In-progress or uncertain operations return 409 without re-execution. Deleted/unavailable
completed outputs return 410 rather than regenerating. Do not automatically create a new key after
a timeout/cancellation: the provider may already have performed work or charged for it.

## Limits, data and failure handling

Defaults are four ordered sources, four outputs, 10 MiB per source, 25 MiB total source bytes,
16,822,272 pixels per source, two concurrent edits **per backend instance**, and a 180-second deadline
bounded by Run cancellation/deadline. Set `IMAGE_EDITING_MAX_INPUT_IMAGES` and
`IMAGE_EDITING_MAX_OUTPUT_IMAGES` to change the counts (1–10). Each model keeps its own maximum.
PNG, JPEG and WebP
inputs must actually decode as single-frame images with matching MIME and bounded dimensions;
filename or metadata alone is not trusted. Animated GIF remains output-only. Object-storage reads
and upstream response bodies are bounded.

Presets are `auto`, `1024x1024` (square), `1536x1024` (landscape), and `1024x1536` (portrait).
GPT Image 2, 2.5 and static 2.6 output also accept capability-validated custom dimensions. OpenAI
editors support PNG, JPEG and WebP with model-specific quality/background/compression controls.
GPT Image 2.6 can additionally produce a validated animated GIF from still references when the
account has preview access. For masked OpenAI edits, GAIA prepares a matching PNG source and alpha mask.
Muse Image 1 returns PNG and uses the size to select an aspect ratio. Muse Image 2 supports exact
dimensions and PNG, JPEG or WebP. All output is decoded and validated;
missing, filtered, malformed or incomplete counts fail instead of being presented as complete.

FLUX 3.1 accepts up to four ordered references in GAIA and returns one PNG (default) or JPEG.
Automatic sizing asks BFL to match the first reference. You can also request exact dimensions within
the model’s limits. The default input pixel limit allows a full-resolution FLUX result to serve as
a reference for the next edit, subject to the configured byte limits. GAIA submits the authorized
bytes as base64, polls the assigned BFL region and saves the edited image to your Library.
See [BFL instruction edits](https://docs.bfl.ai/flux_3_1/flux31_image_edit).

For OpenAI and Meta, GAIA sends saved bytes as provider-specific multipart image edits. Meta needs repeated `image` fields;
the OpenAI SDK's multiple-image `image[]` fields are normalized only for Meta. No Files API upload,
`generation_id`, provider image-continuation reference, provider-URL source
or incremental-preview contract is added. See [OpenAI image edits](https://developers.openai.com/api/reference/resources/images/methods/edit)
and [Meta image generation/editing](https://dev.meta.ai/docs/image-generation).

Durable operation records contain GAIA operation identity, a request fingerprint, status and output
IDs. Temporary source references pin inputs during execution; completion atomically publishes new
Library media and releases pins. Failure/crash recovery marks uncertain operations without replay;
only request-owned, unreferenced staged outputs are eligible for cleanup. Provider retries are
disabled. Credentials, prompts and image bytes do not appear in editing diagnostics.

This does **not** promise zero provider-side retention. The image endpoints have their own data
policies; Responses API `store: false` is not an image-edit retention setting. GAIA's saved original,
edited media and conversation history remain subject to its normal access and deletion policies.

