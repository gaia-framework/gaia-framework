FROM node:24.23.0-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends lldb-19 clang-19 libstdc++-14-dev rustc golang-go delve && rm -rf /var/lib/apt/lists/* && which lldb-dap-19 dlv
ENV GOPATH=/tmp/go GOCACHE=/tmp/cache
USER node
