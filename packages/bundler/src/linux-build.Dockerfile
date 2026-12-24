# The container that `hylo build --target linux-x64` or `linux-arm64` builds a
# game in, from macOS, Windows or Linux. Bun compiles an app only on the system
# that the app is for, so the build needs a Linux of that CPU, and nothing
# else from the image: the app's libraries come prebuilt, for glibc 2.31, from
# the bundler's package for that system.
#
# node:24.24.0-bookworm-slim, by digest.
FROM node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

ENV DEBIAN_FRONTEND=noninteractive PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
# Bun installs a game that has a bun.lock. Chromium draws the page's canvas
# textures during the build; its version is that of the bundler's playwright-core.
ARG BUN_VERSION
ARG PLAYWRIGHT_VERSION
RUN npm install --global "bun@${BUN_VERSION}" \
    && npx --yes "playwright-core@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm
WORKDIR /game
