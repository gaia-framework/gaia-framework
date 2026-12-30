ARG GUEST_ARCH=amd64
FROM --platform=linux/${GUEST_ARCH} debian:bookworm AS guest
ARG GUEST_ARCH
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    dbus-user-session git initramfs-tools libpam-systemd libstdc++6 \
    "linux-image-cloud-${GUEST_ARCH}" openssh-client systemd-sysv \
    && apt-get clean \
    && useradd -m -s /bin/bash --uid 1000 testuser

FROM debian:bookworm
ARG GUEST_ARCH
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    e2fsprogs qemu-system-arm qemu-system-x86 && apt-get clean
WORKDIR /work
COPY prepare.sh boot.sh /usr/local/bin/
RUN --mount=from=guest,target=/guest,rw \
    sed -i 's/\r$//' /usr/local/bin/prepare.sh /usr/local/bin/boot.sh && \
    /bin/bash /usr/local/bin/prepare.sh "$GUEST_ARCH"
USER 1000:1000
ENTRYPOINT ["/bin/bash","/usr/local/bin/boot.sh"]
