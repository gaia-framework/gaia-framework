ARG GUEST_ARCH=amd64
FROM --platform=linux/${GUEST_ARCH} debian:bookworm AS guest
ARG GUEST_ARCH
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    systemd-sysv dbus-user-session linux-image-cloud-${GUEST_ARCH} initramfs-tools \
    openssh-client git libpam-systemd libstdc++6 && apt-get clean
RUN useradd -m -s /bin/bash --uid 1000 testuser

FROM debian:bookworm
ARG GUEST_ARCH
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    qemu-system-x86 qemu-system-arm e2fsprogs && apt-get clean
WORKDIR /work
COPY prepare.sh boot.sh /usr/local/bin/
RUN --mount=from=guest,target=/guest,rw \
    sed -i 's/\r$//' /usr/local/bin/prepare.sh /usr/local/bin/boot.sh && \
    /bin/bash /usr/local/bin/prepare.sh "$GUEST_ARCH"
USER 1000:1000
ENTRYPOINT ["/bin/bash","/usr/local/bin/boot.sh"]
