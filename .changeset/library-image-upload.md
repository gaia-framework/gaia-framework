---
"@gaia-framework/backend-core": minor
"@gaia-framework/core-sdk": minor
---

Add an authenticated Media Library image upload API and TypeScript SDK method. The React Media Library can upload and name images. The Create video dialog accepts saved images, file uploads, and pasted images as references.

Library video generation can finish after navigation, refresh or a lost connection. Pass `delivery: "library"` in the video SDK request options to opt into server-side completion notifications. The default request still cancels on disconnect.

Generated videos have a separate 128 MiB storage default, configurable with BLOB_STORAGE_MAX_GENERATED_VIDEO_BYTES. Provider-specific limits still apply.
