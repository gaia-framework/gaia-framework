FROM ubuntu:24.04
ARG QUALIFICATION_ATTEMPT
LABEL gaia.vm.image-tools.qualification=$QUALIFICATION_ATTEMPT
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl gpgv ubuntu-cloudimage-keyring qemu-utils cloud-image-utils \
    && rm -rf /var/lib/apt/lists/*
COPY prepare-ubuntu-image.sh /usr/local/bin/prepare-ubuntu-image
RUN chmod 0555 /usr/local/bin/prepare-ubuntu-image
USER 1000:1000
WORKDIR /output
ENTRYPOINT ["/bin/bash", "/usr/local/bin/prepare-ubuntu-image"]
