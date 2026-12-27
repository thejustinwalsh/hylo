# linux-image.sh pins each base image by digest. build-linux.sh runs build.sh here.
ARG BASE
FROM ${BASE}

ENV DEBIAN_FRONTEND=noninteractive

# Valve's SDK has the compiler, cmake and most headers. Install only what is
# missing of the headers that SDL3 needs for X11, Wayland and audio, and that
# the audio binding needs for ALSA and D-Bus.
# MORE_PACKAGES is for the build with HYLO_ONE_WGPU, which needs libclang.
ARG MORE_PACKAGES=""
# Debian 11 and its security updates moved to the signed Debian archive.
# SDL3 needs PipeWire 0.3.44 or newer. The backport still targets Debian 11.
# The CMake backport recognizes C17 for the window library.
ARG BULLSEYE_BACKPORTS=0
RUN set -eu; \
    sdk_packages="cmake libpipewire-0.3-dev"; \
    missing=""; \
    if [ "$BULLSEYE_BACKPORTS" = 1 ]; then \
      keyring=/usr/share/keyrings/debian-archive-keyring.gpg; \
      printf '%s\n' \
        "deb [signed-by=$keyring] http://archive.debian.org/debian bullseye main" \
        "deb [signed-by=$keyring] http://archive.debian.org/debian bullseye-updates main" \
        "deb [signed-by=$keyring] http://archive.debian.org/debian bullseye-backports main" \
        "deb [signed-by=$keyring] http://archive.debian.org/debian-security bullseye-security main" \
        > /etc/apt/sources.list; \
      apt-get update && apt-get install -y --no-install-recommends ca-certificates; \
      sed -i 's|http://archive.debian.org/|https://archive.debian.org/|g' /etc/apt/sources.list; \
      sdk_packages=; \
      cmake_version=3.25.1-1~bpo11+1; \
      missing="cmake=$cmake_version cmake-data=$cmake_version"; \
      pipewire_version=0.3.65-2~bpo11+1; \
      for package in libpipewire-0.3-dev libpipewire-0.3-0 libspa-0.2-dev libspa-0.2-modules; do \
        missing="$missing $package=$pipewire_version"; \
      done; \
    fi; \
    for package in $MORE_PACKAGES $sdk_packages build-essential ca-certificates curl git python3 \
        libasound2-dev libdbus-1-dev libdrm-dev libegl-dev libfontconfig-dev libfribidi-dev libgbm-dev libgles-dev \
        libibus-1.0-dev libjack-jackd2-dev libpulse-dev libthai-dev libudev-dev libusb-1.0-0-dev libwayland-dev \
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
