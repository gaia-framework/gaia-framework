FROM node:24.23.0-bookworm-slim
WORKDIR /opt/gaia-machine-fixture
ARG QUALIFICATION_ATTEMPT
LABEL gaia.machine.qualification=$QUALIFICATION_ATTEMPT
COPY package.json .yarnrc.yml yarn.cjs protocol.tgz ./
RUN node yarn.cjs install --mode=skip-build
COPY dist ./dist
USER node
CMD ["node", "dist/integration/authorityFixture.acceptance.js"]
