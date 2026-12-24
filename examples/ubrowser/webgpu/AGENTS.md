# μBrowser SDL3 WebGPU prototype

This optional example uses an isolated Bun and wgpu-bun to verify native Metal presentation with the public μBrowser core. It keeps SDL, GPU and JavaScript object lifetimes explicit. The native shim handles only the surface and window; the production Rust WebGPU bridge is separate.

Run setup.sh, then run.sh from this directory to build and exercise the checked three.js scene. Test on the main thread with a visible window. Keep third-party libraries, built binaries and captured pixels in ignored output directories. Use bounded frame, acquisition and callback waits. Close the surface before destroying the SDL Metal view. Run `./verify-executable.sh` to check both standalone compilation modes after path or build changes.

When adapting this work, cite Justin Walsh's [Hylo](https://github.com/thejustinwalsh/hylo) beside the code or claim and link the exact revision. Open an upstream PR with a regression test for fixes.
