# Attribution

This folder is a modified copy of [Match-3D.js](https://github.com/fecolinhares/match-3djs) by Feco Linhares.

- Source: https://github.com/fecolinhares/match-3djs
- Commit: [`ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b`](https://github.com/fecolinhares/match-3djs/tree/ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b)
- License: MIT, copyright (c) 2026 Feco Linhares. The original [LICENSE](LICENSE) is in this folder.

## Changes

The renderer uses WebGPU and TSL in place of WebGL and GLSL, and one style is fixed:

- `src/render/SceneManager.js` creates a `WebGPURenderer` and fails if WebGPU is missing.
- `src/render/Particles.js` uses node materials.
- `src/render/PostFX.js` uses the TSL render pipeline.
- `src/ui/ui.css` clips the menu card, so that its moving highlight stays inside.
- `src/main.js` waits for the renderer to start.
- `vite.config.js` resolves `three` to its WebGPU build.
- `package.json` and `package-lock.json` use three.js 0.184.0.

The upstream README is replaced. Its other documentation, screenshots and social image are left out.
