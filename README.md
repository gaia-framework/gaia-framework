# GAIA Framework

GAIA is a self-hosted framework for building assistants that use language models, tools and external services. Run the stock chat application or build a backend with `@gaia-framework/backend-core`. Both use the same HTTP API for conversations, durable runs, media, account access and connected devices.

[GAIA website](https://gaiaframework.ai/) · [Developer documentation](https://docs.gaiaframework.com/docs/intro/) · [HTTP API reference](https://docs.gaiaframework.com/api-reference/) · [Platform releases](https://github.com/gaia-framework/gaia-framework/releases)

<details>
<summary>Supported chat, image, video, music, realtime voice and speech providers</summary>

Enable the providers you want on your backend. Hosted services need credentials. For local models, use a running model server that the backend can reach from its host or Docker network.

| Capability | Built-in providers |
| --- | --- |
| [Hosted chat](docs/docs/core-concepts/llms.md) | [Abliteration AI](docs/docs/core-concepts/llms.md#abliteration-ai), Alibaba Cloud, Amazon Bedrock, Anthropic, Azure Foundry, Cerebras, Cloudflare Workers AI, Cohere, DeepSeek, [Empero](docs/docs/core-concepts/llms.md#empero), [Google Gemini and Vertex AI](docs/docs/using-gaia/google-vertex-ai.md), Groq, [Hugging Face Inference Providers](docs/docs/core-concepts/llms.md#hugging-face-inference-providers), Meta, [MiniMax](docs/docs/using-gaia/minimax.md), Mistral, NVIDIA, Ollama Cloud, OpenAI, OpenCode, OpenRouter, [Perplexity](docs/docs/core-concepts/llms.md#perplexity), [Requesty](docs/docs/core-concepts/llms.md#requesty), [Silk Compute](docs/docs/core-concepts/llms.md#silk-compute), Together AI, xAI, [Z.ai](docs/docs/core-concepts/llms.md#zai) |
| [Local chat](docs/docs/core-concepts/llms.md#local-models) | Foundry Local, LM Studio, Ollama |
| Image generation | [Alibaba Cloud (Qwen)](docs/docs/using-gaia/alibaba-model-studio.md), Black Forest Labs, Google, [Ideogram](docs/docs/using-gaia/ideogram.md), [Meta (Muse Image 2 and 1)](docs/docs/using-gaia/meta-providers.md#muse-image), [MiniMax](docs/docs/using-gaia/minimax.md), OpenAI, [Requesty (GPT Image, MAI Image and Gemini Flash Image)](docs/docs/core-concepts/llms.md#requesty-images), Together AI, [Vidu Q2](docs/docs/using-gaia/vidu.md#still-images) |
| [Image editing](docs/docs/using-gaia/image-editing.md) | Alibaba Cloud, Black Forest Labs, [Ideogram](docs/docs/using-gaia/ideogram.md), [Meta (Muse Image 2 and 1)](docs/docs/using-gaia/meta-providers.md#muse-image), [MiniMax](docs/docs/using-gaia/minimax.md), OpenAI, [Requesty (GPT Image, MAI Image and Gemini Flash Image)](docs/docs/core-concepts/llms.md#requesty-images) and [Vidu Q2](docs/docs/using-gaia/vidu.md#still-images). Google AI and Vertex AI support [Nano Banana 3 and painted selections](docs/docs/using-gaia/nano-banana-3.md). Google Gemini also supports [conversational image editing](docs/docs/using-gaia/nano-banana-2-1.md). |
| Music generation | [Google Gemini API (Lyria 4)](docs/docs/using-gaia/music-generation.md) |
| Video generation | [Alibaba Cloud (HappyHorse, Wan 3.0 and HappyWan)](docs/docs/using-gaia/alibaba-model-studio.md#video-generation), Azure (Sora), [Black Forest Labs (FLUX 3.1 Video)](docs/docs/using-gaia/flux-video.md), Google (Veo and Gemini Omni), [Ideogram](docs/docs/using-gaia/ideogram.md#video), [Meta (Muse Video 2)](docs/docs/using-gaia/meta-providers.md#muse-video-2), [MiniMax](docs/docs/using-gaia/minimax.md), [Sand AI (MAGI-2)](docs/docs/using-gaia/sand-ai.md), Together AI (Seedance), [Vidu (Q3 Pro, Q3 Turbo and Q4 Preview)](docs/docs/using-gaia/vidu.md) |
| [Realtime voice](docs/docs/core-concepts/realtime.md#models) | Azure OpenAI, Google Gemini Live, OpenAI, xAI. [Live calls](docs/docs/core-concepts/live.md) also support GPT-Live, Familiar and [Meta Muse Realtime Voice](docs/docs/core-concepts/live.md#meta-muse-realtime-voice). |
| [Speech to text](docs/docs/using-gaia/transcription.md#supported-workflows) | Azure (including [MAI-Transcribe 2.5 and 2](docs/docs/using-gaia/transcription.md#azure-mai-transcribe)), [Cohere Transcribe 2 and Nano](docs/docs/using-gaia/transcription.md#cohere-transcribe-2), ElevenLabs, Google, Groq, Meta, [MiniMax](docs/docs/using-gaia/minimax.md), OpenAI, Together AI |
| [Live speech translation](docs/docs/using-gaia/transcription.md#live-translation) | Google Gemini Live Translate, OpenAI GPT Realtime Translate |
| [Text to speech](docs/docs/using-gaia/speech.mdx#text-to-speech) | Amazon Polly, Azure, Deepgram, ElevenLabs, Empero (PiVo), Google, [MiniMax](docs/docs/using-gaia/minimax.md), OpenAI, Together AI |
| [Personal voice cloning](docs/docs/using-gaia/speech.mdx#voice-cloning-upload-limits) | ElevenLabs, [MiniMax](docs/docs/using-gaia/minimax.md#personal-voices) |

Google chat, embeddings, image and video generation, speech, and Live audio are available through the Gemini Developer API and Vertex AI. Available models depend on the route and location. [Google provider setup](docs/docs/using-gaia/google-vertex-ai.md)

</details>

<a href="docs/web-demo.md">
  <img src="docs/static/img/web-demo-cover.jpg" width="800" alt="GAIA web chat planning a release approval and an inventory alert demo, with Watchers and Workflows visible in the sidebar"><br>
  Watch the 2:02 web walkthrough of chat, workflows, watcher alerts, and Computer control
</a>

## Getting started

To try GAIA, run the published Linux AMD64 containers and open the chat app in your browser. To work on the backend or web app, follow [Develop from source with Yarn](docs/docs/getting-started/setup.md).

### 1. Initialize GAIA

You’ll need Git, Node.js 24 and Docker with Compose. In Bash or Zsh, replace `you@example.com` with the email you’ll use to sign in.

```sh
git clone --branch main --depth 1 https://github.com/gaia-framework/gaia-framework.git
cd gaia-framework

node infra/compose/self-hosted/init.mts you@example.com
```

The initializer enables email sign-in and generates your owner password. In `~/.gaia/self-hosted/backend.env`, copy the value of `INITIAL_OWNER_PASSWORD` between the quotes into your password manager. To choose your own, replace that value with a strong password before starting GAIA.

### 2. Start the published containers

For this new installation, save the release version and start the stack. Docker downloads the images on the first run.

```sh
cp infra/compose/self-hosted/compose.release.yaml ~/.gaia/self-hosted/compose.override.yaml
echo 'GAIA_IMAGE_VERSION=1.0.0' >> ~/.gaia/self-hosted/.env

. ./infra/compose/self-hosted/compose.sh
dc up -d --no-build --wait
```

### 3. Sign in and send your first message

Open [the chat app at localhost:3000](http://localhost:3000), choose email sign-in and use your owner email and password. After signing in, remove only `INITIAL_OWNER_EMAIL` and `INITIAL_OWNER_PASSWORD` from `backend.env`. Your account is saved in the database.

Before sending a message, [connect a model provider](docs/docs/getting-started/quickstart.md#connect-a-model-for-your-first-chat). Run `dc up -d --no-build --wait` again to apply your changes, then select your model in chat.

For other sign-in options or deployment instructions, see the [first sign-in guide](https://docs.gaiaframework.com/docs/getting-started/first-sign-in/) and [self-hosting guide](docs/docs/deployment/self-hosted.md).

## Add your own tool

Keep tools specific to your team in your own backend app. For example, register a function that GAIA can call when someone asks “When is support open?”

```ts
import { startGaiaBackend } from "@gaia-framework/backend-core";

await startGaiaBackend({
  tools: [{
    id: "support",
    description: "Support team information",
    functions: [{
      schema: {
        name: "get_support_hours",
        description: "Look up the support team's office hours.",
        parameters: { type: "object", properties: {} },
      },
      handler: () => "Monday to Friday, 09:00–17:00 Eastern.",
    }],
  }],
});
```

Set `tools.capabilities.support.enabled` to `true` in your app’s configuration. The [first-tool walkthrough](docs/docs/getting-started/extend-gaia.md) covers setup, enabling the function in chat and checking its answer. For a complete backend application, see [gaia-example-app](https://github.com/gaia-framework/gaia-example-app).

Have a tool that would be useful across GAIA installations? You can [propose it as a built-in tool](CONTRIBUTING.md#before-you-start) for `@gaia-framework/backend-core` so other operators can enable it.

## Connect a computer with a Local Agent

A Local Agent lets GAIA dispatch actions to a Windows, macOS or Linux computer you connect. For example, ask GAIA to list the files in a project folder on your laptop. The agent runs the action on that computer within its configured permissions and returns the result to chat.

Follow the [Local Agent setup](docs/docs/using-gaia/local-agent.mdx#starting-the-agent) to enable the backend tool and start the agent with the GAIA CLI. Open **Connected Devices** in the web app to see the computer. For a headless Linux host, Raspberry Pi or Arduino, choose the runtime that matches the job. [Kali Linux setup](docs/docs/using-gaia/linux-agent.mdx#kali-linux-setup) · [Choose a device runtime](docs/docs/using-gaia/device-runtimes.mdx#choose-a-runtime)

## GAIA Code

Start a coding task in [GAIA Assistant](docs/docs/using-gaia/gaia-code/overview.md#delegate-from-a-personal-chat) or open the [web workbench](apps/code-frontend/README.md). Review a patch against its tests before asking GAIA to publish a branch or open a pull request.

[![GAIA Code showing the overnight calendar fix, regression tests and TypeScript changes](apps/code-frontend/docs/media/gaia-code-web-cover.jpg)](apps/code-frontend/docs/media/gaia-code-web.mp4)

[Watch the fix (1:58)](apps/code-frontend/docs/media/gaia-code-web.mp4) · [Choose a host and set permissions (0:40)](apps/code-frontend/docs/media/gaia-code-setup.mp4) · [Chapter guide and sample data](apps/code-frontend/docs/walkthroughs.md) · [Set up Chrome](apps/local-agent/docs/chrome.md)

## Build and operate an application

| Task | Where to start |
| --- | --- |
| Develop the GAIA Code workbench | [Web client](apps/code-frontend/README.md), [task browser](docs/docs/architecture/code-task-browser.md), [Chrome setup from the Store or source](apps/local-agent/docs/chrome.md) |
| Call the API from a client | [Browser SDK](packages/browser-sdk/README.md), [Node SDK](packages/node-sdk/README.md), [shared SDK contracts](packages/core-sdk/README.md), [HTTP endpoints and schemas](https://docs.gaiaframework.com/api-reference/) |
| Extend the backend | [Backend package](packages/backend-core/README.md), [architecture and module boundaries](docs/docs/architecture/backend-architecture.md), [configuration reference](https://docs.gaiaframework.com/docs/core-concepts/configuration-reference/) |
| Manage access | [First owner](docs/docs/deployment/owner-bootstrap.md), [sign-in configuration](docs/docs/deployment/authentication-setup.md), [Admin dashboard](docs/docs/using-gaia/clients/admin-dashboard.md) |
| Deploy your installation | [Container images](docs/docs/deployment/container-images.md), [Kubernetes and Helm](docs/docs/deployment/kubernetes.md), [chart examples](charts/gaia-backend/examples/README.md), [reusable infrastructure](https://github.com/gaia-framework/gaia-infrastructure) |
| Connect machines and hardware | [Local agent](docs/docs/using-gaia/local-agent.mdx), [device runtimes](docs/docs/using-gaia/device-runtimes.mdx), [embedded firmware kit](firmware/gaia-embedded-device-kit/README.md) |

## Clients and companion projects

| Project | Purpose |
| --- | --- |
| [Web client](apps/frontend/) and [Admin dashboard](apps/admin-frontend/) | Chat with assistants and administer an installation from a browser. |
| [User CLI](packages/cli/) and [Admin CLI](packages/admin-cli/) | Access GAIA from a terminal or maintain an installation. |
| [Android](https://github.com/gaia-framework/gaia-android), [iOS](https://github.com/gaia-framework/gaia-ios) and [Windows](https://github.com/gaia-framework/gaia-windows) | Connect a native client to your server. |
| [Bots](https://github.com/gaia-framework/gaia-bots) | Connect messaging platforms to GAIA. |
| [Device runtimes](https://github.com/gaia-framework/gaia-device-runtimes) | Connect hardware such as Raspberry Pi peripherals and Arduino boards. |
| [GAIA Code](docs/docs/using-gaia/gaia-code/overview.md) · [Web](apps/code-frontend/README.md), [Android](https://github.com/gaia-framework/gaia-code-android), [Apple](https://github.com/gaia-framework/gaia-code-apple) and [Windows](https://github.com/gaia-framework/gaia-code-windows) | Delegate coding tasks on approved repositories, inspect changes and run checks before publishing. |
| [Code Review Action](https://github.com/gaia-framework/gaia-code-review-action) | Request a GAIA review on a GitHub pull request. |
| [Example app](https://github.com/gaia-framework/gaia-example-app) | Build and deploy a backend with application-owned configuration and tools. |
| [Infrastructure](https://github.com/gaia-framework/gaia-infrastructure) | Provision and operate deployment infrastructure with reusable examples. |

## Contributing and releases

Start with [contributor setup and PR conventions](CONTRIBUTING.md) and [development and testing](docs/docs/getting-started/development.md). Public npm packages have independent Changesets versions. Containers use the platform release version. The [changelog](CHANGELOG.md) links to both histories.

## License

GAIA's first-party code is available under the [MIT License](LICENSE).
Dependencies retain their own licenses; see [third-party notices](THIRD_PARTY_NOTICES.md).

## Trademarks

GAIA, GAIA Framework, and the associated names, logos, icons, and visual marks are trademarks of
the GAIA Framework project. The MIT License covers the code, not these marks.

The applications and documentation include only the artwork needed to build, document, and
distribute unmodified GAIA Framework software. Modified or derived products should use their own
names and branding and must not imply that they are official GAIA Framework releases or endorsed
by the project.

For permission or questions, contact [contact@gaiaframework.com](mailto:contact@gaiaframework.com).
