# The build container for the Linux libraries: Valve's Steam Runtime 3 "sniper"
# SDK (Debian 11, glibc 2.31). A library built here loads on the Steam Deck, in
# the Steam Linux Runtime, and on any distribution with glibc 2.31 or later.
# https://gitlab.steamos.cloud/steamrt/steamrt/-/blob/steamrt/sniper/README.md
#
# build-linux.sh builds this image and runs build.sh in it.

# linux-image.sh pins the images by digest, and also those of the Steam Runtime 4
# for test-linux.sh. To update, read the digest of the `latest` tag of
# steamrt/sniper/sdk, steamrt/sniper/sdk/arm64, steamrt/steamrt4/sdk and
# steamrt/steamrt4/sdk/arm64 from the registry.
ARG BASE=registry.gitlab.steamos.cloud/steamrt/sniper/sdk@sha256:ee829e4437aa6470b1c094ce52b99f4723ac4b32ccd0c8e13e8750a9949d728c
FROM ${BASE}

ENV DEBIAN_FRONTEND=noninteractive

# The SDK has the compiler, cmake and most headers. Install only what is
# missing of the headers that SDL3 needs for X11, Wayland and audio, and that
# the audio binding needs for ALSA and D-Bus.
# MORE_PACKAGES is for the build with HYLO_ONE_WGPU, which needs libclang.
ARG MORE_PACKAGES=""
RUN missing=""; \
    for package in $MORE_PACKAGES curl libasound2-dev libdbus-1-dev libdrm-dev libgbm-dev libpulse-dev libwayland-dev \
        libx11-dev libxcursor-dev libxext-dev libxfixes-dev libxi-dev libxkbcommon-dev \
        libxrandr-dev pkg-config; do \
      dpkg -s "$package" >/dev/null 2>&1 || missing="$missing $package"; \
    done; \
    if [ -n "$missing" ]; then \
      echo "installing:$missing" \
      && apt-get update && apt-get install -y --no-install-recommends $missing \
      && rm -rf /var/lib/apt/lists/*; \
    fi

ARG RUSTUP_VERSION=1.28.2
ARG RUSTUP_TARGET=x86_64-unknown-linux-gnu
ARG RUSTUP_SHA256=20a06e644b0d9bd2fbdbfd52d42540bdde820ea7df86e92e533c073da0cdd43c
ARG RUST_VERSION
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN curl --fail --silent --show-error --location --output /tmp/rustup-init \
      "https://static.rust-lang.org/rustup/archive/${RUSTUP_VERSION}/${RUSTUP_TARGET}/rustup-init" \
    && echo "${RUSTUP_SHA256}  /tmp/rustup-init" | sha256sum -c - \
    && chmod +x /tmp/rustup-init \
    && /tmp/rustup-init -y --no-modify-path --profile minimal --default-toolchain "${RUST_VERSION}" \
    && rm /tmp/rustup-init \
    && chmod -R a+rwX /opt/rustup /opt/cargo

WORKDIR /workspace
CMD ["/bin/bash"]
