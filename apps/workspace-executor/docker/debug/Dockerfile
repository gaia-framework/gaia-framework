# Optional offline DAP layer for managed Code terminals only.
ARG EXECUTOR
FROM ${EXECUTOR}
USER root
ADD --checksum=sha256:3de923cdca73124a59f380cef34fbfd7c04d1b9640128247551959f85a9c9813 \
    https://files.pythonhosted.org/packages/04/90/727107de3bd0293183e511ef2dd89b2997b115593dfb8b0f58307f2ef11c/debugpy-1.8.23-py2.py3-none-any.whl /tmp/debugpy.zip
ADD --checksum=sha256:e106f4b93e28240a6d02587709c9b243b866f0fa4a2db3fc44d6e7f69bef27d4 \
    https://github.com/microsoft/vscode-js-debug/releases/download/v1.151.0/js-debug-dap-v1.151.0.tar.gz /tmp/js-debug.tar.gz
RUN mkdir /opt/dap && python3 -I -m zipfile -e /tmp/debugpy.zip /opt/dap && \
    tar -xzf /tmp/js-debug.tar.gz -C /opt/dap && \
    rm /tmp/debugpy.zip /tmp/js-debug.tar.gz && \
    test -f /opt/dap/js-debug/src/dapDebugServer.js
USER node
