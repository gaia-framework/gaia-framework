FROM python:3.11.17-slim-bookworm@sha256:0a310eeecf4e1f5a0743f9a6520c90c88d089c903ca5fd283f501e3a805f5f89

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOME=/home/gaia-runtime \
    MPLCONFIGDIR=/tmp/matplotlib

WORKDIR /opt/gaia-runtime
COPY requirements.txt requirements-notebook-pdf.txt ./
ARG PYTHON_RUNTIME_PROFILE=full
COPY locks/${PYTHON_RUNTIME_PROFILE}.txt ./requirements.lock
RUN case "$PYTHON_RUNTIME_PROFILE" in \
        full) apt-get update \
            && apt-get install -y --no-install-recommends ffmpeg libgl1 libglib2.0-0 \
            && rm -rf /var/lib/apt/lists/* ;; \
        notebook-pdf) : ;; \
        *) echo "Unknown Python runtime profile: $PYTHON_RUNTIME_PROFILE" >&2; exit 1 ;; \
    esac \
    && pip install --no-cache-dir --only-binary=:all: --require-hashes -r requirements.lock \
    && groupadd --gid 10001 gaia-runtime \
    && useradd --uid 10001 --gid 10001 --create-home --shell /usr/sbin/nologin gaia-runtime \
    && chmod -R a+rX /opt/gaia-runtime /usr/local/lib/python3.11/site-packages \
    && mkdir -p /runtime/input /runtime/internal /runtime/output \
    && ln -s /runtime/output /mnt/data \
    && chown -R 10001:10001 /runtime

USER 10001:10001
WORKDIR /runtime
