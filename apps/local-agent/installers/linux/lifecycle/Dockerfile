ARG GUEST_ARCH=amd64
FROM --platform=linux/${GUEST_ARCH} debian:bookworm AS guest
ARG GUEST_ARCH
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    systemd-sysv dbus-user-session linux-image-cloud-${GUEST_ARCH} initramfs-tools \
    openssh-client git libpam-systemd libstdc++6 && apt-get clean

FROM debian:bookworm
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends qemu-system-x86 qemu-system-arm e2fsprogs
COPY --from=guest / /guest/
COPY boot.sh /boot-test.sh
RUN sed -i 's/\r$//' /boot-test.sh
ENTRYPOINT ["/bin/bash","/boot-test.sh"]
