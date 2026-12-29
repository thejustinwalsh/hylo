---
"@hylo/bundler": minor
"@hylo/core": minor
---

Select native bundler optimization defaults for Bun AOT, Static Hermes and Hermes bytecode. All three targets continue to skip the JavaScript optimizer by default. The existing `--optimize` overrides work across the Vite and Bun page builds. Exclude the published Three.js WebGPU bundles that contain TSL from the JavaScript optimizer.
