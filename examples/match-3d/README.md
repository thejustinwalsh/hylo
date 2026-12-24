# Match-3D

A 3D match-three game that runs in a browser and builds into a native macOS app with Hylo.

The game is [Match-3D.js](https://github.com/fecolinhares/match-3djs) by Feco Linhares, used under the [MIT license](LICENSE). This copy renders with WebGPU and TSL. [ATTRIBUTION.md](ATTRIBUTION.md) gives the source commit and lists the changes.

## Browser

```sh
npm ci
npm run dev
```

## Native app

This needs macOS on arm64. First follow the setup steps in the [native host](../../packages/host/blitz-dom/README.md). Then run this from the repository root:

```sh
npm --prefix examples/match-3d ci
bun run hylo build examples/match-3d
open examples/match-3d/dist-native/match-3d.app
```

The build compiles the shaders recorded in [hylo-shaders](hylo-shaders/scenes.ts). After a change to the game's materials or to three.js, record them again:

```sh
bun run hylo record examples/match-3d --scripts --replace
```

The game has no Hylo code. The script in `hylo-shaders` runs only while recording. The bundler makes every change that a native build needs.
