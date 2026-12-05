---
title: Google Gemini and Vertex AI
---

GAIA can use two independent routes to Gemini. Select a **Google** model to use a Gemini Developer API key from AI Studio. Select a **Vertex AI** model to bill requests to a Google Cloud project and control the processing location. Both routes can run on one backend. The choice is recorded in the model ID, such as `google/gemini-3.5-flash` or `vertex/gemini-3.5-flash`.

## Connect the Gemini Developer API

Set `GOOGLE_LLM_PROVIDER_ENABLED=true` and `GOOGLE_AI_API_KEY` in the backend environment to enable Google chat. No Google Cloud CLI login is required for this route. Existing `google/` selections keep using the configured API key. [Google Gemini models](../core-concepts/llms.md#google-gemini)

## Connect Vertex AI

1. Choose a Google Cloud project with billing enabled. Enable the **Vertex AI API** (`aiplatform.googleapis.com`). Give the backend identity permission to invoke the intended models. The **Vertex AI User** role is a starting point. An identity using a quota project also needs `serviceusage.services.use` on it.
2. For local development, run `gcloud auth application-default login` and choose the account that has access to that project. If you need to select its quota project, run `gcloud auth application-default set-quota-project YOUR_PROJECT_ID`. The Google authentication library stores the local credentials and refreshes access tokens. A browser session in Cloud Console alone does not authenticate the backend.
3. Set the following in the backend environment. Replace the project and choose a location that serves your model. Restart each API and worker process that uses the configuration.

   ```dotenv
   VERTEX_PROJECT=your-project-id
   VERTEX_LOCATION=global
   VERTEX_LLM_PROVIDER_ENABLED=true
   ```

4. Open the chat model picker and select a **Vertex AI** model. A permission error calls for checking the workload identity, API, and project. A model unavailable in your location calls for choosing a supported model or deliberately configuring another location. Google does not promise regional processing for `global`. [Authentication setup](https://cloud.google.com/vertex-ai/generative-ai/docs/start/gcp-auth) · [Cloud model locations](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/locations)

### Containers and deployed workers

On Google Cloud, assign the workload a service account with the required access. Outside Google Cloud, use workload identity federation with your hosting platform. The workload exchanges its identity for short-lived Google credentials. For local Docker development, mount your local ADC JSON file **read-only** into the backend and set `GOOGLE_APPLICATION_CREDENTIALS` to its path **inside the container**. Keep credentials out of source, container images, browser environment variables, and GAIA's YAML configuration. Apply the same identity setup to any worker handling Vertex jobs. [Application Default Credentials](https://cloud.google.com/docs/authentication/provide-credentials-adc) · [Workload identity federation](https://cloud.google.com/iam/docs/workload-identity-federation)

If a Vertex tool call needs user approval, configure `TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY` on the API and every worker. Use the same persistent secret across restarts. GAIA binds a paused call to its original Vertex project and location so another worker can resume it with the same configuration.

## Enable individual capabilities

The stock configuration reads the following server-side switches. All default to disabled.

| Capability | Backend environment variable | YAML setting |
| --- | --- | --- |
| Chat | `VERTEX_LLM_PROVIDER_ENABLED` | `ai.llm.providers.vertex.enabled` |
| Embeddings | `VERTEX_EMBEDDINGS_PROVIDER_ENABLED` | `ai.embeddings.providers.vertex.enabled` |
| Image generation | `VERTEX_IMAGES_PROVIDER_ENABLED` | `ai.images.providers.vertex.enabled` |
| Video generation | `VERTEX_VIDEOS_PROVIDER_ENABLED` | `ai.videos.providers.vertex.enabled` |
| Speech and Live | `VERTEX_SPEECH_PROVIDER_ENABLED` | `ai.speech.providers.vertex.enabled` |

The switches share `ai.vertex.project` and `ai.vertex.location`. Google serves some models in different locations. For example, the following settings work together for chat, file transcription, translation, embeddings, image generation, conversational Live audio, Veo, and Omni:

```dotenv
VERTEX_LOCATION=global
VERTEX_REALTIME_LOCATION=us
VERTEX_VEO_LOCATION=us-central1
```

`VERTEX_SPEECH_LOCATION` selects the speech location. Conversational Live audio uses that location unless you set `VERTEX_REALTIME_LOCATION`. You can also set `VERTEX_EMBEDDINGS_LOCATION`, `VERTEX_IMAGES_LOCATION`, and `VERTEX_OMNI_LOCATION` independently. Pick locations consistent with your deployment's data residency requirements. The backend uses the configured route for each request and reports errors from that route.

Inspect the model catalog for available inputs and model IDs. Keep using a saved index's original embedding model until you deliberately re-index with a Vertex embedding profile. [Embedding profiles](../core-concepts/embeddings.md)

For generated video, select a Vertex Veo model such as `vertex/veo-3.1-generate-001` or an available Omni model. GAIA imports the completed video into its attachment store. An explicit `google/` model selection continues to target the Developer API. Google lists its retired Developer API Veo models in the [Gemini API deprecation schedule](https://ai.google.dev/gemini-api/docs/deprecations).

Veo returns video bytes directly by default. To have Veo write its output to your private Cloud Storage bucket, set `VERTEX_VIDEO_OUTPUT_BUCKET` (`ai.videos.providers.vertex.outputBucket`). Give the Vertex service identity permission to create objects and the backend identity permission to read them. GAIA assigns a fresh directory under `gaia/video-output/` for each render and imports the result as a GAIA attachment. Apply a lifecycle deletion rule to that prefix. This setting is independent of the input staging bucket.

GAIA waits for the provider to finish each render. If a chat worker exits after submission and before saving the result, the tool's outcome is uncertain. GAIA does not submit a second paid render automatically. Check the original operation or the configured output bucket before requesting another render.

### Video attachments

GAIA retains the original upload in its configured attachment store and checks access when resolving it for a model. The Developer API uses Google's Files API. Vertex accepts inline video within its request limit. Set `VERTEX_STAGING_BUCKET` (`ai.vertex.stagingBucket`) to a dedicated private bucket name to stage clips. Grant GAIA's backend and workers object read/create access there, and ensure Vertex can read the objects. Enable public access prevention. Apply an object lifecycle rule to delete objects under `gaia/video/` after your chosen retention period. Google Cloud storage and retention charges apply. All processing workers must use the same bucket in a location consistent with your data policy. Chats store the GAIA media ID, so switching providers does not require uploading the original file again from the client. [Video attachments](./gemini-video-understanding.md) · [Cloud video input](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/capabilities/video-understanding)

Before setting the bucket name, run `gcloud storage buckets describe gs://YOUR_BUCKET` as a storage administrator. Check the owning project, location, effective public access prevention, uniform bucket-level access, and the lifecycle deletion rule. Account for any retention or soft-delete policy when choosing the retention period. GAIA uses the bucket you supply and relies on its existing access and retention policies.
