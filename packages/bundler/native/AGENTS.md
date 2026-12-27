# Platform packages

A native build needs three libraries that this repository compiles: the window library, SDL3 and the Blitz DOM library. Each supported system gets them from its own npm package in [../platforms](../platforms), so that a user needs no compiler. The main package lists every platform package as an optional dependency, and npm and Bun install only the one whose `os`, `cpu` and `libc` fields match.

| Package key    | Built on                              | Graphics API |
| -------------- | ------------------------------------- | ------------ |
| `darwin-arm64` | macOS 15 runner, for macOS 13 and up  | Metal        |
| `linux-x64`    | Debian 11 container, glibc 2.31       | Vulkan       |
| `linux-arm64`  | Debian 11 container, glibc 2.31       | Vulkan       |
| `steam-x64`    | Steam Runtime 4 SDK, glibc 2.41       | Vulkan       |
| `win32-x64`    | Windows runner, static C runtime      | D3D12        |

Each platform package depends on the `@wgpu-bun` package with wgpu-native and on the pinned Bun for that system. Those two are not copied into it.

[src/platforms.ts](../src/platforms.ts) is the table of systems and file names. [src/native-files.ts](../src/native-files.ts) finds the installed files and explains what to do when the system is not supported or the package is missing.

An Intel Mac (`darwin-x64`) and Windows on arm64 (`win32-arm64`) have no package, because `@wgpu-bun` has none for them. On Linux everything in an app loads with glibc 2.31. The published `@wgpu-bun` shim needs 2.34 and the published audio binary of node-web-audio-api needs 2.35, so `build.sh` builds both again from their sources in the same container, pinned by commit and hash in [versions.sh](versions.sh), and the app takes those. The audio binding is built with its default features and plays through ALSA; see [audio/](audio/README.md). The package job loads every library in that container, which is the required check. [test-linux.sh](test-linux.sh) runs a built app on a software driver in a Steam Runtime container; the `runtime-game` jobs do that in the Steam Runtime 4 as an optional smoke test, only when the workflow is started by hand, and they cannot fail it. They passed on x64 and arm64. The container installed Xvfb and Mesa, printed glibc 2.41, and then gave no output for 20 minutes, where the app should have run under `xvfb-run`. Nobody has looked into why. The Steam Runtime 3 image has no usable software driver, so no app runs there. An app also loads `libfontconfig.so.1`, `libasound.so.2` and `libdbus-1.so.3`, and does not start without them.

## Main package

The main package has the `hylo` command and the host's sources, because every app is compiled from them. [stage.mjs](stage.mjs) runs before `npm pack`. It writes `dist/`, which mirrors the needed part of the repository under the same paths: the command bundled to JavaScript for Node, and the TypeScript files of [packages/host](../../host) that the pinned Bun compiles into an app. The dependencies of the main package are those of `packages/host/package.json`.

## Names

The name of the main package is in [../package.json](../package.json) and nowhere else. A platform package is called `<main name>-<key>`. After changing the name, the version or the table, run:

```bash
node packages/bundler/native/packages.mjs
```

It writes the platform `package.json` files, the optional dependencies of the main package and the fixed group in `.changeset/config.json`. A test fails when they are out of date.

## Build

```bash
bash packages/bundler/native/build.sh         # macOS and Windows (Git Bash)
bash packages/bundler/native/build-linux.sh   # generic Linux, needs Docker
HYLO_NATIVE_KEY=steam-x64 bash packages/bundler/native/build-linux.sh
node packages/bundler/native/licenses.mjs <key>
node packages/bundler/native/linkage.mjs check packages/bundler/platforms/<key>/lib --key <key>
```

`build.sh` needs cmake, a C compiler, cargo, libclang and curl. It downloads SDL3 and the `@wgpu-bun` package of the system, checks each against the SHA-256 in [versions.sh](versions.sh), and writes the libraries to `platforms/<key>/lib`. Nothing it downloads or builds is committed.

`build-linux.sh` uses [Debian 11](linux-image.sh) for generic glibc Linux. `HYLO_NATIVE_KEY=steam-x64` builds a separate kit in Valve's Steam Runtime 4 SDK. Both images are pinned by digest. SDL3 loads X11, Wayland and the audio systems only when it uses them, so it starts without any of them. The window asks for X11 first and falls back to Wayland. `SDL_VIDEODRIVER=wayland` forces Wayland, which no test runs yet.

`licenses.mjs` writes `THIRD-PARTY-LICENSES.txt` with the licenses of μBrowser, Bun, and every Rust crate in the Blitz DOM library and the audio binding. The SDL3 license is copied by the build. `hylo build` joins them with the licenses of the npm packages in the app and writes `licenses.txt` into it (`../src/app-licenses.ts`). Bun's npm package has no license file, so [licenses](licenses) has a copy of its text for the pinned version. With a new Bun, get `LICENSE.md` of that tag from its repository; the script fails until the file is there.

Both build scripts put wgpu-native and Blitz into one library, `libwgpu_native`. See [one-wgpu](../../host/one-wgpu). `HYLO_ONE_WGPU=0` builds `libhylo_blitz_dom` alone instead, for the released wgpu-native. The one library needs libclang: the Xcode tools and the LLVM of the Windows runners have it, and the Linux image installs it. `licenses.mjs`, `publish.mjs` and the bundler look at which of the two files the package has. `linkage/` has a record for each.

## Linkage check

[linkage.mjs](linkage.mjs) records for each library what it needs, where it looks for it, and the oldest system it loads on. The files are in [linkage/](linkage). The check fails when a build differs from them, when a library refers to a path of the build machine, when a macOS library is not signed, or when a Linux library needs a glibc newer than `--max-glibc`. After an intended change, run `capture` in place of `check` on that system, or copy the text that the failed check prints, and commit it.

`linkage.mjs audit <folder> --key steam-x64 --max-glibc 2.41` verifies the x86-64 ELF headers, checks the runtime compatibility and build paths, and prints linkage records for the new Steam kit. The package and game tests load the actual libraries in the matching runtime.

## Workflows

- [native.yml](../../../.github/workflows/native.yml) builds each platform package on its own GitHub-hosted runner, packs it, installs the tarball into an empty project outside the checkout, and runs [smoke.ts](smoke.ts) there with the pinned Bun. The smoke test loads the libraries as an app does, lays out a document, opens a window and gets an adapter. Linux uses Xvfb and the lavapipe software Vulkan driver, and Windows the adapter that the runner has.
- The `game` jobs of the same workflow are the end-to-end test on every system. The steps are in [.github/actions/test-game](../../../.github/actions/test-game/action.yml). [e2e/run.mjs](e2e/run.mjs) installs the packed main and platform packages into a project outside the checkout, once with npm and once with Bun. The [build action](../../../.github/actions/build-game/README.md) builds [the test game](e2e/game) there with `npx hylo` and `bunx hylo`. Then each app runs off screen with its play script, which checks a rendered pixel before and after a key press and the text of the page. On Linux the app for players is compiled ahead of time and needs a GPU, so the job only checks that it was built and that its libraries are found, and runs a `--no-aot` copy on the software driver instead.
- [.github/actions/build-game](../../../.github/actions/build-game/README.md) is the action that a game's own repository uses to build its app on each system.
- [release.yml](../../../.github/workflows/release.yml) is the changesets flow, with the actions from `thejustinwalsh/workflows`. See [the release steps](#release).
- [changeset.yml](../../../.github/workflows/changeset.yml) writes a changeset for a pull request.

## Release

1. Changes land on `release` with changesets. The Release workflow opens or updates a "chore: release" pull request that bumps the versions.
2. Merging that pull request runs the workflow again. With no pending changesets and a version that npm lacks, it builds the native libraries on every system, publishes the platform packages with [publish.mjs](publish.mjs), and then lets `changeset publish` publish the main package. Changesets alone would publish them all at once, in no order.
3. A version that npm already has is skipped, so a failed run can be started again.

Run the workflow by hand with `dry-run` checked to build and pack everything and publish nothing.

While `"private": true` is in the main `package.json`, nothing is published and the workflow only maintains the release pull request.
