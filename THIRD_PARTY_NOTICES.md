# Third-party components

GAIA's first-party code is licensed under [MIT](LICENSE). Dependencies retain
their own licenses, copyright notices and attribution requirements; the framework
license does not replace those terms.

- The root workspace and documentation site each include the Yarn 4.12.0 CLI.
  See Yarn's BSD 2-Clause license in the [root workspace](.yarn/releases/LICENSE-yarn.md)
  and the [docs workspace](docs/.yarn/releases/LICENSE-yarn.md). The CLI bundle
  also includes notices for its dependencies.
- JavaScript dependencies are recorded in the root and docs lockfiles. Keep their
  packaged license/notice files when redistributing installed dependencies or
  bundled application assets.
- Native voice libraries have additional binary and transitive notices. See
  [the media runtime notice](packages/voice-media-runtime/NOTICE.md). Its declared
  versions and licenses are checked against the installed package metadata.
- Runtime/container images include their base distribution, system packages and
  language dependencies. Preserve the notices distributed in those images,
  including the system package copyright files and Python package metadata. See
  [Container images](#container-images).
- Browser engines and optional media tools can have terms separate from their
  JavaScript adapters. Review the actual binaries shipped with a distribution.

## Container images

Published GAIA images redistribute third-party software under that software's own
licenses. GAIA does not modify these components. Notable ones:

| Image | Component | License | Source |
| --- | --- | --- | --- |
| Base image (`docker/Dockerfile.base`), used by the backend image | `ffmpeg` and its libraries from Debian | GPL-2.0-or-later (Debian's build enables GPL components) and LGPL-2.1-or-later | [Debian source packages](https://sources.debian.org/src/ffmpeg/) |
| Base image | yt-dlp, installed from PyPI | Unlicense | [yt-dlp](https://github.com/yt-dlp/yt-dlp) |
| Base image | Deno, copied from the official `denoland/deno` image | MIT | [Deno](https://github.com/denoland/deno) |
| Jupyter runtime (`runtimes/jupyter`, default `full` profile) | `ffmpeg` from Debian | GPL-2.0-or-later and LGPL-2.1-or-later | [Debian source packages](https://sources.debian.org/src/ffmpeg/) |
| Jupyter runtime (`full` profile) | PyMuPDF | AGPL-3.0, or a commercial license from Artifex | [PyMuPDF](https://github.com/pymupdf/PyMuPDF) |
| Jupyter runtime (`full` profile) | PyAV, OpenCV (`opencv-python-headless`) and `imageio-ffmpeg` | BSD-3-Clause, Apache-2.0 and BSD-2-Clause, each bundling FFmpeg builds under LGPL or GPL terms | Each project's PyPI page and repository |
| All images | Debian base system packages | Per package | `/usr/share/doc/<package>/copyright` inside the image, and [Debian sources](https://sources.debian.org/) for the exact version listed by `dpkg -l` |

The Jupyter `notebook-pdf` profile installs none of the Jupyter components above.
GAIA's own code does not link to PyMuPDF. It is installed in the Jupyter runtime for
code that runs inside that sandbox. Corresponding source for Debian packages is
available from Debian's archive for the exact versions in each image, and Python and
npm packages are available from their registries.

The optional [Chromium sandbox profile](infra/compose/self-hosted/puppeteer/seccomp.json)
is derived from [Moby Profiles seccomp v0.2.3](https://github.com/moby/profiles/tree/seccomp/v0.2.3/seccomp)
under the [Apache License 2.0](infra/compose/self-hosted/puppeteer/LICENSE).
GAIA adds namespace and filesystem rules for Chromium on Linux amd64 and arm64.

Check the exact lockfile and image digest used for each release. This index is
not an exhaustive dependency-license inventory or a substitute for the component
licenses included in the distribution. GAIA names and artwork are covered by the
[Trademarks section of the README](README.md#trademarks).
