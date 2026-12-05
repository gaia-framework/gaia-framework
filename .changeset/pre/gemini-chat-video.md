---
"@gaia-framework/backend-core": minor
"@gaia-framework/core-sdk": minor
---

Support MP4 attachments in Gemini chat and expose video input in the model catalog. Conversations can switch to a text-only model and return to the original attachment. The SDK requests the expanded v1 model catalog, where clients can check `inputModalities` for `video` and ignore unfamiliar values.
