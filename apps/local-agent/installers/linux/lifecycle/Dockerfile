FROM debian:bookworm AS guest
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    systemd-sysv dbus-user-session linux-image-cloud-amd64 initramfs-tools \
    openssh-client git libpam-systemd libstdc++6 && apt-get clean

FROM debian:bookworm
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends qemu-system-x86 e2fsprogs
COPY --from=guest / /guest/
COPY boot.sh /boot-test.sh
ENTRYPOINT ["/bin/bash","/boot-test.sh"]
