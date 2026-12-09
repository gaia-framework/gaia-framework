# Nano Banana 3

Open **Media Library → Create image**, choose **Nano Banana 3** under Google AI or Vertex AI, describe the image and select **Generate image**. GAIA saves the result in your library. In chat, a tool-capable model can make the same request through `generate_image`.

| Route | Image generation and painted edits | Image chat |
| --- | --- | --- |
| Gemini Developer API | `google/nano-banana-3` | `google/gemini-nano-banana-3` |
| Vertex AI, global location | `vertex/nano-banana-3` | `vertex/gemini-nano-banana-3` |

For chat tool calls, enable `IMAGE_GENERATION_TOOL_ENABLED` and select Image Generation in the assistant’s tools. Enable the corresponding [image provider](../core-concepts/llms.md) and configure its Developer API key or Vertex project and credentials. For native conversational edits or video input, enable the matching chat provider too. The default Google and Vertex standalone image model is Nano Banana 2.

## Output options

Choose PNG for a transparent background or JPEG for opaque output. Leave size on the model default to let Gemini choose the composition. Square presets request 1K, 2K, 4K or 8K. For a custom raster size, enter dimensions such as `768x512`. GAIA accepts multiples of 16 with 262,144 to 4,194,304 total pixels and an aspect ratio up to 8:1.

An 8K PNG can exceed GAIA’s default 25 MiB media limit. For opaque 8K images choose JPEG, or configure `BLOB_STORAGE_MAX_INPUT_MEDIA_BYTES` for the file sizes you intend to store. Each raster layer counts as a separate generated image for provider billing.

## Work with a saved image

Enable image editing to use saved sources. **Upscale a saved image** preserves the source aspect ratio. Choose a target of 2K, 4K or 8K. Actual dimensions depend on the source. For an 8K target, start with a 2K-tier source or upscale a smaller image to 2K first. **Separate raster layers** asks for a background and transparent foregrounds and saves the returned PNGs individually.

**Isolate a subject** saves a transparent PNG from a library image. Name the object to keep, or leave the field empty to keep the main subject. In chat, use `generate_image` with `operation: "cutout"` and the source media ID.

Describe color, typography and lighting in the prompt. For example, ask to recolor the sail to `#B995DB`, set the title “Harbor” in Phudu Black, or move the lamp to the left and adjust its shadow. A raster result bakes these choices into the pixels. For an exact brand font or a title you can retype later, use a design document with a live text layer.

For a painted edit in chat, select **Use for edit**, choose the Nano Banana 3 editor and paint the area to change. The selection applies to one source. Both source and mask use the same oriented dimensions. Paint reflections or shadows too if they should change.

For video input, attach a clip to the Nano Banana 3 image chat model and describe the still image you want. This uses ordinary video input. See [Google’s image generation guide](https://ai.google.dev/gemini-api/docs/image-generation) and the [Vertex model reference](https://docs.cloud.google.com/gemini/platform/models/gemini/nano-banana-3).

## Edit layers in the Media Library

On a saved Nano Banana 3 image, choose **Edit layers → Prepare layers**. GAIA sends the original image to the same Gemini or Vertex provider once to reconstruct its layers. Choose **Original** and **Layers** to compare the supplied image with the reconstruction. On photographs, compare surface textures and lighting before exporting. Images returned by the chat `generate_image` tool also have **Edit layers** when their original model is available and image editing is enabled.

Click a visible object or choose it in **Layer**. The layer list also lets you reach objects covered by other artwork. Text elements have a text field. Elements with a solid fill or stroke have a color control. Drag the selected layer, set its offsets, or focus the preview and use the arrow keys (Shift moves ten units). Text baked into raster pixels has no editable text field. Moving a shared element updates its references, which can include shadows.

To move a lamp and its glow together, select the lamp, choose **Link layers**, then click its glow or choose the separate glow group under **Link with**. Drag either member, use the arrow keys, or set an offset. **Unlink layer** keeps the current positions. A glow painted into the background cannot be linked separately. Saved drafts retain links. SVG export groups adjacent linked siblings and records link IDs for separated elements so their stacking order is preserved.

**Save edits** keeps the editable draft in this browser for this account and source image. Reopening the draft requires no additional generation. Under **Export**, **Download SVG** preserves editable elements for another editor. **Download PNG** exports the current composition. GAIA displays only supported passive SVG elements and uses locally available fonts.
