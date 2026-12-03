# Package checks

Build the packages before checking their archives:

```sh
yarn build:sdks
yarn build:cli
yarn build:admin-cli
yarn build:device-runtimes
yarn build:backend-dependencies
yarn test:package-artifacts
yarn test:packed-sdks
yarn workspace @gaia-framework/backend-core verify:prompt-package
```

`test:package-artifacts` packs every non-private workspace under `packages/`.
It checks the shipped entrypoints, licenses, README files, repository metadata
and resolved dependency ranges, and rejects compiled tests and repository-only
material. Backend prompts, worker entrypoints and device templates must remain
in their archives. The check needs the `tar` executable, available in Windows
and the development container. It does not publish packages.

`test:packed-sdks` installs local SDK archives into a temporary consumer outside
the monorepo, then compiles ESM, CommonJS and bundler consumers and loads both
JavaScript entrypoint forms. Its third-party dependencies install without npm
credentials. The backend prompt check separately loads templates from an
extracted archive.

Workspace dependencies remain linked in source manifests. Yarn replaces
`workspace:^` with compatible version ranges when it creates an archive.
Publication access and registry authentication remain controlled by the existing
release workflows; these checks do not change that policy.
