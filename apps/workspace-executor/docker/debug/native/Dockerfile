FROM node:24.23.0-trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        clang-19 delve golang-go libstdc++-14-dev lldb-19 rustc \
    && rm -rf /var/lib/apt/lists/* \
    && which lldb-dap-19 dlv
ENV GOPATH=/tmp/go GOCACHE=/tmp/cache
USER node
