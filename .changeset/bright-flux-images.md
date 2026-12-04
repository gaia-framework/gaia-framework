---
"@gaia-framework/backend-core": minor
---

Add Black Forest Labs FLUX 3.1 Image generation with automatic or explicit dimensions and JPEG or PNG output. Poll the BFL region that accepted the job and honor cancellation. Remove the unavailable FLUX Pro, Canny and Depth routes.

Fix remote media downloads on Node versions that request an array of resolved addresses, so generated images can be saved to the Library.

Add FLUX 3.1 as an image editor. Edit up to four saved reference images into one PNG or JPEG using the existing approval and Library workflows.

Raise the default image-editing input limit to 16,822,272 pixels per image so a 4096 × 4096 result can be edited again. Deployments can set a lower limit with `ai.images.editing.maxInputPixels`.

Keep internal run and approval recovery images out of the Media Library so editing a saved image does not list extra copies of the original.
