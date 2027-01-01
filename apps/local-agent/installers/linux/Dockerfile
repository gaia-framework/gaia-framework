# Use the digests of multi-architecture images for both native runners.
FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS deb
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
ARG VERSION
RUN --network=none --mount=type=bind,target=/build sh /build/release-installed.sh deb "$VERSION"

FROM fedora:45@sha256:a7d72ba2745b100a3351087472e5ee7b2450af7cf331e7673007e3817612839c AS rpm
RUN dnf -y --setopt=install_weak_deps=False install git-core rpm-build libstdc++ diffutils && dnf clean all
# Debian and Fedora use glibc. Repackage the exact verified binary.
COPY --from=deb /usr/bin/gaia-local-agent /tmp/agent
ARG VERSION
RUN --network=none --mount=type=bind,target=/build sh /build/release-installed.sh rpm "$VERSION"

FROM node:24.23.0-alpine@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54 AS apk
RUN apk add --no-cache git
ARG VERSION
RUN --network=none --mount=type=bind,target=/build sh /build/release-installed.sh apk "$VERSION"

# File export only. There is no entry point or application process.
FROM scratch
USER 65532:65532
COPY --from=deb /out/ /
COPY --from=rpm /out/ /
COPY --from=apk /out/ /
