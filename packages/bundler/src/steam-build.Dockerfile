# The Steam build uses Valve's x64 Steam Linux Runtime 4 SDK as its base.
# Use the same SDK pin as the Steam native library package in native/linux-image.sh.
FROM node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node-tools
FROM registry.gitlab.steamos.cloud/steamrt/steamrt4/sdk@sha256:e40be07386a331aac273d901786891f53e335b0b999e3168b8b79d9032ec76a8

COPY --from=node-tools /usr/local/bin/node /usr/local/bin/node
COPY --from=node-tools /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm

# Playwright on the Debian 13-based SDK is a build tool for canvas textures.
ENV DEBIAN_FRONTEND=noninteractive PLAYWRIGHT_BROWSERS_PATH=/opt/browsers PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=debian13-x64
ARG BUN_VERSION
ARG PLAYWRIGHT_VERSION
RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && npm install --global "bun@${BUN_VERSION}" \
    && npx --yes "playwright-core@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm
WORKDIR /game
