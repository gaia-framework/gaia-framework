# GAIA Framework

GAIA is a self-hosted framework for building assistants that use language models, tools and external services. Run the stock chat application or build a backend with `@gaia-framework/backend-core`. Both use the same HTTP API for conversations, durable runs, media, account access and connected devices.

[Developer documentation](https://docs.gaiaframework.com/docs/intro/) · [HTTP API reference](https://docs.gaiaframework.com/api-reference/) · [Platform releases](https://github.com/gaia-framework/gaia-framework/releases)

<a href="docs/web-demo.md">
  <img src="docs/static/img/web-demo-cover.jpg" width="800" alt="GAIA web chat with a five-minute rehearsal plan and the full navigation sidebar"><br>
  Watch the web walkthrough (1:20)
</a>

## Getting started

To run the backend and chat web app on one machine, install Git, Node.js 24 and Docker with Compose. From Bash or Zsh on a Linux container host, replace `you@example.com` with the address you will use for the first owner account.

```sh
git clone https://github.com/gaia-framework/gaia-framework.git
cd gaia-framework
node infra/compose/self-hosted/init.mts you@example.com
. ./infra/compose/self-hosted/compose.sh
docker build -t gaia-self-hosted-base:local -f docker/Dockerfile.base .
dc config --quiet
dc build backend
dc build frontend
dc up -d --wait
```

Open [the chat app](http://localhost:3000). Sign in with your email and the generated password in `~/.gaia/self-hosted/backend.env`. Save the password, remove the two `INITIAL_OWNER_*` entries from that file and run `dc up -d --wait` again. Configure a model provider before sending your first message. The [self-hosting guide](docs/docs/deployment/self-hosted.md) covers keys, model configuration, storage and backups.

For development with Yarn, follow [set up the monorepo](docs/docs/getting-started/setup.md). To build an application outside this repository, [add your first tool](docs/docs/getting-started/extend-gaia.md) or start from the [example app](https://github.com/gaia-framework/gaia-example-app).

## Build and operate an application

| Task | Where to start |
| --- | --- |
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
