# Python runtime

This image packages the dependencies for GAIA's bounded Python/Jupyter execution.
It runs as UID/GID 10001. Docker disables networking and supplies a read-only
root filesystem and script mount. ACI uses a fresh group on the configured
subnet and a private Azure Files share. Both publish files written to `/mnt/data`.

## Choosing an image

The default build includes the scientific, plotting, document and media packages
in `requirements.txt`. Use it for general-purpose assistants. The optional
`notebook-pdf` build installs the Jupyter kernel, nbconvert, and `pypdf` with
encryption support. It suits installations that run standard-library Python and
PDF tasks. Choose the full build for pandas, Matplotlib, FFmpeg, or other
dependencies outside the smaller package set.

To build the smaller image in your Azure registry, run this from the repository
root, substituting your registry name. Use the resulting digest for
`RUNTIME_EXECUTOR_ACI_PYTHON_IMAGE` in the form
`<registry>.azurecr.io/gaia/jupyter@sha256:<digest>`.

```sh
registry=myregistry
az acr build --registry "$registry" --image gaia/jupyter:notebook-pdf --build-arg PYTHON_RUNTIME_PROFILE=notebook-pdf --platform linux/amd64 runtimes/jupyter
az acr repository show --name "$registry" --image gaia/jupyter:notebook-pdf --query digest --output tsv
```

Both profiles execute notebooks and publish files written to `/mnt/data`.
The profile is selected when the operator builds the image and applies to every
Python runtime job configured to use that image.

For local Docker, build with the same `--build-arg`, tag the image and set
`RUNTIME_EXECUTOR_DOCKER_PYTHON_IMAGE` to that tag.

## Updating Python dependencies

Edit `requirements-notebook-pdf.txt` for packages shared by both profiles, or
`requirements.txt` for packages specific to the full image. Each image installs
from its own lock file in `locks/`. The lock pins direct and transitive Python
dependencies and pip verifies wheel hashes during the build.

From `runtimes/jupyter`, regenerate the locks with uv 0.10.9. The universal
resolution preserves platform markers. Add `--upgrade` for an intentional
refresh of all versions allowed by the inputs.

```sh
uv pip compile --python-version 3.11 --universal --generate-hashes --no-header --no-annotate --index-url https://pypi.org/simple -o locks/notebook-pdf.txt requirements-notebook-pdf.txt
uv pip compile --python-version 3.11 --universal --generate-hashes --no-header --no-annotate --index-url https://pypi.org/simple -o locks/full.txt requirements.txt
```

Review the lock diffs, rebuild both profiles, and run their offline image checks.

## PDF migration

`pypdf[crypto]` replaces the retired `PyPDF2==3.0.1` package and resolves
[GHSA-4vvm-4w3v-6mr8](https://github.com/advisories/GHSA-4vvm-4w3v-6mr8).
The crypto extra explicitly supplies AES support.

Change `from PyPDF2 import PdfReader, PdfWriter` to
`from pypdf import PdfReader, PdfWriter`. The old namespace is deliberately absent;
there is no source rewriting or compatibility shim. Existing notebooks/scripts
using that namespace need migration before adopting this image. Common API checks
do not establish compatibility for every third-party notebook.

## Offline integration checks

From the repository root, in PowerShell:

```powershell
docker build -t gaia-python-runtime:check runtimes/jupyter
docker run --rm --network none gaia-python-runtime:check python -m pip check
docker run --rm --network none --read-only `
  --cap-drop ALL --security-opt no-new-privileges `
  --memory 1536m --cpus 1 --pids-limit 128 `
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=256m `
  --env HOME=/tmp/home `
  --mount "type=bind,source=$PWD/runtimes/jupyter/tests,target=/tests,readonly" `
  gaia-python-runtime:check python -m unittest discover -s /tests -p 'test_*runtime.py' -v
```

For the smaller image, add `--build-arg PYTHON_RUNTIME_PROFILE=notebook-pdf`
to the build, use a separate image tag in all three commands, and select
`test_kernel_runtime.py` as the unittest pattern.

These are image integration tests, not ordinary TypeScript unit tests. They cover
PDF extraction/merge/write/metadata, AES encryption, bounded EOF-comment parsing,
malformed input rejection, notebooks, video encoding and decoding, and offline NLP behavior. The existing
`runtimes.yml` workflow runs these checks on affected pull requests without cloud
credentials or paid provider calls. On pushes to main/develop, it publishes the
same built image only after the applicable checks pass. PR runs never log into
the registry or publish an image.

## Video

[PyAV](https://pyav.basswood-io.com/) replaces MoviePy. MoviePy 2.2.1, its latest
release, requires Pillow below 12, which kept this image on a Pillow version with open
advisories. Video remains available through:

- PyAV (`import av`) for encoding, decoding and frame access, with frames convertible to
  Pillow images and NumPy arrays.
- The `ffmpeg` command line.
- OpenCV (`cv2.VideoCapture` and `cv2.VideoWriter`).
- imageio, through its `pyav` plugin and its `imageio-ffmpeg` plugin.

Code that imports `moviepy` must move to one of these. `imageio-ffmpeg`, `decorator`,
`proglog` and `python-dotenv` were installed through MoviePy and remain pinned, so code
that uses them directly is unaffected.

## Advisories

Pillow 13.0.0 fixes the open Pillow advisories. NLTK 3.10.4 fixes the
[model-artifact path restrictions](https://github.com/advisories/GHSA-8mgp-746c-j5xp)
and the other open NLTK advisories, and pypdf 6.21.4 fixes the open pypdf advisories.
Still do not rely on NLTK's `pathsec` as the boundary for untrusted code: GAIA's
executor must enforce filesystem isolation. Do not mount unrelated secrets or data.

Passing these checks does not establish that arbitrary untrusted documents or NLP
workflows are safe, or qualify an ACI deployment.
