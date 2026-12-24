# μBrowser native WebAudio provider

This optional example supplies the Rust WebAudio engine through its pinned Node-API package. The portable library owns global installation and the native provider owns audio processing. Keep native packages and captured artifacts in ignored directories. Use a silent test signal for automated hardware checks. Compare deterministic offline samples against Node, and validate the real-time context together with the SDL/Metal renderer.

The first `AudioContext` of a run costs 100 to 235 ms inside the library's constructor. About 60 ms builds a table, about 80 ms connects to the audio server, and about 20 ms loads the first output unit. [context.ts](context.ts) pays these while the app loads: the provider builds the table, and [audio-device.c](../audio-device.c) does the rest on a background thread. The context is the library's own, unchanged. Do not start a context on the silent sink and move it with `setSinkId`. The library cannot move a graph that the page is using: that aborted the process about once in 15 runs, and it can block the main thread for good. Run `./run.sh --audio-context` after changing this. It plays almost nothing.

Cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside code or claims derived from this work and link the exact revision. Open upstream PRs with regression tests for fixes.
