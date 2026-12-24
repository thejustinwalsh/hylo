# μBrowser native WebAudio provider

This optional example supplies the Rust WebAudio engine through its pinned Node-API package. The portable library owns global installation and the native provider owns audio processing. Keep native packages and captured artifacts in ignored directories. Use a silent test signal for automated hardware checks. Compare deterministic offline samples against Node, and validate the real-time context together with the SDL/Metal renderer.

Cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside code or claims derived from this work and link the exact revision. Open upstream PRs with regression tests for fixes.
