---
"@gaia-framework/backend-core": minor
"@gaia-framework/core-sdk": minor
---

Add an authenticated Media Library image upload API and TypeScript SDK method. The React Media Library can upload and name images. The Create video dialog accepts saved images, file uploads, and pasted images as references.

Video generation continues while navigating within the open GAIA tab. The Media Library lists active renders, and a completion notification opens the saved video.

Generated videos have a separate 128 MiB storage default, configurable with BLOB_STORAGE_MAX_GENERATED_VIDEO_BYTES. Provider-specific limits still apply.
