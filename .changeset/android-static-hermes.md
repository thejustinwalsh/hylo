---
"@hylo/bundler": minor
---

Add an experimental Android release build mode with `--target android --aot`. It compiles the game and its bundled workers with Static Hermes and requires Android NDK 28 or newer. Hermes bytecode with a JIT remains the Android default and can be selected explicitly with `--no-aot`.
