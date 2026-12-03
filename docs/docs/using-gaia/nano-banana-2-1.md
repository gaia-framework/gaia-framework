---
title: Nano Banana 2.1
---

# Nano Banana 2.1

GAIA supports `gemini-nano-banana-2.1` through its existing Google `generateContent`
adapters. No Interactions migration or default-model change is included.

| Workflow | GAIA model ID |
| --- | --- |
| Chat generation and native conversational editing | `google/gemini-nano-banana-2.1` |
| Images API and `generate_image` | `google/nano-banana-2.1` |

Enable the existing Google LLM/image providers and configure `GOOGLE_AI_API_KEY`
server-side. For the generation tool, enable `IMAGE_GENERATION_TOOL_ENABLED` and
select Image Generation / `generate_image` in tool settings or the assistant's tool policy.
Native Nano Banana chat editing requires no `edit_image` function; this model does not
support custom function calling. Global tool preferences must not redirect native editing.

## Chat

Select **Nano Banana 2.1** and send:

> Create one flat orange triangle centered on a white background.

Then use **Use for edit**, or continue the same conversation:

> Change only the triangle to blue. Preserve its shape and the white background.

The chat profile supports text/image input and output, native assistant-image history,
65,536 input tokens and 32,768 output tokens. These conservative bounds use the lower
of the supplied documentation and observed live model metadata, which currently disagree.
Provider execution remains buffered;
GAIA's normal Run events, persistence and image presentation still apply. Existing
canonical media IDs and Google reconstructed-history handling are reused.

Supported reasoning settings are `minimal`, `medium` and `high`. Model default omits
an explicit level, allowing Google's documented `medium`. Other explicit levels are
rejected; `none` retains GAIA's existing thought-visibility semantics and does not
promise to disable Google's internal thinking.

## Images API and tools

Authenticated `POST /api/v1/images` accepts the existing request shape:

```json
{
  "model": "google/nano-banana-2.1",
  "prompt": "One flat orange triangle centered on a white background.",
  "numberOfImages": 1,
  "size": "1024x1024"
}
```

Responses remain `{ images, media }`; existing SDK generation methods need no new
fields. The generation tool uses the same alias and existing authorization/persistence.
Google's existing one-to-four image limit and 1K size mappings remain unchanged:
`1024x1024`, `1536x1024` and `1024x1536`.

Older Nano Banana models and all explicit/global defaults remain available and unchanged.
This minimal addition does not expose 2K/4K, new aspect ratios, 14-reference fusion,
video/PDF input, search grounding, image-provider editing or new UI controls.

Model contract: [Google AI Studio model documentation](https://aistudio.google.com/docs/models/gemini-nano-banana-2.1)
and [Google Cloud model documentation](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/nano-banana-2-1).
