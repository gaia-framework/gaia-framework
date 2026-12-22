# Chromium sandbox for the self-hosted backend

The optional `addons/puppeteer.yaml` overlay runs Chromium in the backend
container. It requires a Linux host with unprivileged user namespaces and
a backend version that supports `tools.puppeteer.requireSandbox`. Images through
`1.16.0` ignore this setting. Run the preflight with the intended backend image
before enabling browser tools.
Follow the [self-hosted instructions](https://docs.gaiaframework.com/docs/deployment/self-hosted/#chromium-sandbox)
to enable it. The overlay does not turn on the browser tool.

## Policy

`seccomp.json` is derived from [Moby Profiles seccomp v0.2.3](https://github.com/moby/profiles/blob/seccomp/v0.2.3/seccomp/default.json)
(Copyright The Moby Authors, [Apache 2.0](./LICENSE)). The SHA-256 of the
upstream file is `536529b665dd0972c37bfb569f5d4ac8a53592e7b00752bc39ff063ca9864c74`.
GAIA appends five rules for Linux amd64 and arm64. The backend drops all
Linux capabilities and sets `no-new-privileges`. Keep these settings together.

- `clone` permits three additional combinations of namespace flags. Chromium
  uses a user namespace, a PID namespace, or a user, PID and network namespace
  together. The filter masks the namespace bits in argument zero.
- `unshare` accepts only the additional flag value `CLONE_NEWUSER`.
- `chroot` lets Chromium restrict its filesystem inside its child namespace.
  The backend has no `CAP_SYS_CHROOT` in its original namespace.

Docker applies this policy to every process in the backend container.
The file contains no application configuration or credentials. It replaces
Docker's built-in profile, so review changes to Moby's default on engine
upgrades. When updating the baseline, retain upstream rules in order, append
the Chromium rules, update the source and checksums, and run the Compose and
browser acceptance tests. From the checkout root, run
`node --test infra/compose/tests/*.test.mjs` to check the recipe and profile.
