# Build a Hylo native app

This action builds a Vite game into a native app on a GitHub runner and uploads the app folder. A build makes an app for the system that it runs on, so use a matrix with one runner per system.

The game lists the Hylo bundler in the `devDependencies` of its `package.json`. The action installs the game's dependencies from its lockfile and runs `hylo build` from them.

```yaml
jobs:
  app:
    strategy:
      matrix:
        runner: [macos-15, ubuntu-24.04, ubuntu-24.04-arm, windows-2025]
    runs-on: ${{ matrix.runner }}
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
      - uses: thejustinwalsh/hylo/.github/actions/build-game@<commit>
        with:
          name: my-game
```

Replace `<commit>` with a full commit ID of this repository, and pin `actions/checkout` by commit as well.

Each job uploads an artifact named after the app and the system, such as `my-game-linux-x64`. On macOS and Linux it holds one `.tar.gz` file, because an artifact does not keep the executable's file mode. On Windows it holds the app folder.

| Input | Default | Meaning |
| --- | --- | --- |
| `folder` | `.` | The game's folder. |
| `name` | the folder's name | The name of the executable. |
| `play` | | A play script to compile into the app. |
| `arguments` | | More arguments for `hylo build`. |
| `runner` | `npx` | `npx` or `bunx`. With `bunx`, set up Bun before this action. |
| `install` | `true` | Install the game's dependencies first. |
| `node-version` | `24` | The Node.js to set up. Leave it empty when the job already has Node.js 22.14 or later. |
| `artifact` | app name and system | The artifact's name. Leave it empty to upload nothing. |
| `retention-days` | `14` | How long to keep the artifact. |
| `smoke-test` | `false` | Also run the game off screen on the runner. |

The outputs are `app`, the path of the app folder, `artifact`, and `smoke`, the folder of the app that the smoke test ran.

Supported runners are macOS on arm64, Linux on x64 and arm64, and Windows on x64. An Intel Mac and Windows on arm64 do not work, because wgpu-bun has no native package for them.

A Linux runner has no GPU, so the build there does not run the app: it packs the shader recordings that the game commits in `hylo-shaders/`, and the app is not tested. Set `smoke-test: true` to test it. On Linux the action then installs Xvfb, Mesa's software Vulkan driver and the libraries that an app loads (fontconfig, PipeWire, ALSA and D-Bus), builds a second copy with `--no-aot` in `dist-native-smoke`, and runs that copy off screen. The app for players is compiled ahead of time and stops on the software driver, which is why the test needs its own copy. The uploaded artifact is always the app for players. On macOS and Windows the smoke test runs the same app.

On a Linux runner without Google Chrome the action also downloads Chromium, which draws the page's canvas textures during the build.

For a Steam artifact, use `arguments: --target steam` on a Linux runner with Docker. The artifact name ends in `-steam-x64`. The Steam build uses Bun’s JIT by default. With `smoke-test: true`, the action runs that artifact off screen on software Vulkan inside the pinned Steam Linux Runtime 4 SDK.
