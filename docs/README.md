# GAIA Framework Documentation

The developer documentation uses [Docusaurus](https://docusaurus.io/). Edit guides in `docs/`. Use Node 24, Yarn 4.12.0 and TypeScript 5.9.3.

### Installation

Install the root workspace dependencies first so the offline API contract generator is available:

```sh
cd ..
yarn install --immutable
cd docs
```

```
yarn install --immutable
```

### Local Development

```
yarn start
```

Run these commands from this `docs` directory. It has a separate lockfile from the
framework workspaces. The development server uses `http://localhost:4000`.

### Backend configuration reference

From the repository root, run `yarn config:reference` after changing the backend schema or `apps/backend/config.yaml`. Commit the updated `docs/static/config-reference.json`. The docs development and build commands regenerate it. CI runs `yarn config:reference:check` before building so a stale snapshot fails the check. The generator reads the checked-in template without loading operator overlays or expanding credentials. New declared fields appear automatically. For a new cross-field validation rule, add a matching scenario and regression assertion in `scripts/config-reference/`.

### Build

```
yarn typecheck
yarn build
```

`start` and `build` use the root workspace to compile the machine protocol, generate the
configuration reference and prepare the hosted API reference. Generated
files in `generated/api-reference/` are ignored by Git. The navbar's **API Reference** link opens
the read-only Scalar reference with raw YAML/JSON downloads and a service selector.

The build writes static content to `build/` and rejects broken links. Use `yarn serve`
to inspect the built site.

Each article and generated section index has a **Copy page** button. Its Markdown
is also available at `index.md` under the page URL. If an MDX component supplies
article content, include that content in the Markdown export and check both views.

For a local Docker build, run `yarn prepare:reference` from `docs/`, then return to the repository root before
`docker build -t gaia-docs ./docs`. The Docker build consumes those prepared assets; it fails if they
are missing. CI generates and transfers them from the same revision. `yarn build:site` is the internal
site-only build used after preparing the assets. Release download handling is documented in
[OpenAPI Generation and Maintenance](docs/guides/openapi-generation.md#publish-reference-assets).

### Hosting

Docs CI builds the site and validates the OpenAPI downloads without publishing credentials.
On pull requests, manual runs and non-publishing pushes, it also builds and smoke-tests the standalone Docs image.

To publish to your own Azure Static Web App, set these under **Settings → Secrets and variables → Actions**:

- Set the repository variable `DOCS_PUBLISH_BRANCH` to the branch that publishes your site (`main` for the GAIA documentation site). Choose a branch covered by the Docs workflow's push filters.
- Set the Actions secret `AZURE_STATIC_WEB_APPS_DOCS_TOKEN` to the deployment token for that app.

On a qualifying push to the selected branch, the deploy job uploads the site from the successful build, then verifies the live deep links and OpenAPI downloads. Leave the variable unset for build-only CI, including on forks.

To check a custom hostname after deployment, run the same verifier from the repository root. Supply the deployed commit so the check also detects an older site still serving valid files.

```sh
DOCS_URL=https://docs.gaiaframework.com GITHUB_SHA="$(git rev-parse HEAD)" node docs/verify-deployment.mjs
```

### Sidebar organization

`sidebars.ts` discovers every documentation page automatically. The typed generator in
`sidebarNavigation.ts` groups related pages by document ID without moving source files or changing
their URLs. To place a new page in an existing topic, add its ID to that topic's document list.
Unassigned pages remain visible under their existing folder category.

The top-level category positions and Getting Started sequence retain their reading order.
Self-hosting, Authentication & Accounts, Execution & Conversations, and MQTT use their declared topic order to
introduce foundational concepts before specialized guides. These exceptions are listed in
`readingOrderCategories`; update each topic's document list to change its reading sequence.
Other categories sort by displayed label, ignoring old `sidebar_position` values. Concise navigation-only
labels live in the generator; article titles and contents remain independent. New topic indexes use
explicit slugs, while existing category metadata and URLs are retained.

After editing navigation, run `yarn typecheck` and `yarn build` from this directory, then inspect
`yarn start` locally. Check that existing pages and category links remain reachable before committing.
