#!/usr/bin/env bash
# Run a built app in a Steam Runtime container on Mesa's software Vulkan driver,
# and check what its play script reports. The runtime is 3, where glibc is
# 2.31, or 4 with HYLO_STEAM_RUNTIME=4.
# Usage: test-linux.sh <app folder> <name> <bun>
# The app is a --no-aot build: one that is compiled ahead of time stops on a
# software driver. It needs --web-address http://127.0.0.1:47150/, where the check
# has a server. <bun> runs the check. Needs Docker.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repository="$(cd "$here/../../.." && pwd)"
app="$(cd "$1" && pwd)"
name="$2"
bun="$(cd "$(dirname "$3")" && pwd)/$(basename "$3")"
HYLO_STEAM_RUNTIME=${HYLO_STEAM_RUNTIME:-3}
source "$here/linux-image.sh"
# The container is thrown away, so the display and the driver are installed in it.
# Without --init, xvfb-run becomes process 1. The X server does not tell process 1
# that it is ready, so xvfb-run would wait forever.
docker run --rm --platform "$platform" --init --env DEBIAN_FRONTEND=noninteractive \
  --volume "$repository":/workspace:ro --volume "$app":/app:ro --volume "$bun":/usr/local/bin/bun:ro \
  --workdir /workspace "$image" bash -euc '
    ldd --version | head -1
    apt-get update 2>&1 | tail -4
    apt-get install -y --no-install-recommends xvfb xauth libvulkan1 mesa-vulkan-drivers | tail -1
    echo "Starting the game"
    cp -r /app /tmp/app
    xvfb-run -a bun packages/bundler/native/e2e/run.mjs check --app /tmp/app --name "$0"' "$name"
