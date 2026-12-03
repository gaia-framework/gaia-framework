# Changelog

## Platform releases

Open **Releases** in the GitHub repository you installed from and select the platform tag you run.
Each new stable release shows the platform version, the versions of all public npm packages,
and the PRs grouped by SDK or app. Unmatched PRs appear under **Other changes**. From a clone,
use `gh release list` to see the available versions or `gh release view --web` to open the latest
release. The public distribution uses the [organization's Releases page](https://github.com/gaia-framework/gaia-framework/releases).

To save one Markdown history grouped by platform version, run this from a checkout with Node 24
and GitHub CLI. Use `gh auth login` with an account that can read the repository.

```sh
gh api --paginate --slurp 'repos/{owner}/{repo}/releases?per_page=100' | node scripts/release/export-platform-changelog.ts > CHANGELOG-platform.md
```

The export includes published stable platform releases, newest version first. To export specific
versions, pass their tags after the script name, for example `v1.2.0 v1.1.0`. An explicitly
requested tag can include a draft you have access to. To read one version directly, use `gh release view TAG`.

## npm packages

Each independently versioned npm package keeps its history in `packages/<name>/CHANGELOG.md`.
See the [backend core](packages/backend-core/CHANGELOG.md), [browser SDK](packages/browser-sdk/CHANGELOG.md),
[Node SDK](packages/node-sdk/CHANGELOG.md), or [CLI](packages/cli/CHANGELOG.md), or
[browse all packages](packages/).
