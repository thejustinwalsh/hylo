# linux-image.sh pins each base image by digest. build-linux.sh runs build.sh here.
ARG BASE
FROM ${BASE}

ENV DEBIAN_FRONTEND=noninteractive

# Valve's SDK has the compiler, cmake and most headers. Install only what is
# missing of the headers that SDL3 needs for X11, Wayland and audio, and that
# the audio binding needs for ALSA and D-Bus.
# MORE_PACKAGES is for the build with HYLO_ONE_WGPU, which needs libclang.
ARG MORE_PACKAGES=""
RUN missing=""; \
    for package in $MORE_PACKAGES build-essential ca-certificates cmake curl git python3 \
        libasound2-dev libdbus-1-dev libdrm-dev libegl-dev libfontconfig1-dev libgbm-dev libpulse-dev libwayland-dev \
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
