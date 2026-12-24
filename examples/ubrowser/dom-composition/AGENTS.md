# Single-document native composition experiment

This optional proof verifies an ordinary HTML canvas as one painted node in a Blitz document. Keep the native checker, Vite fixture, and WebGPU experiment separate from the portable μBrowser core. Run `bun run test:dom-composition` from the Hylo root. With local Chromium installed, run `npm --prefix examples/ubrowser/dom-composition run test:browser` after the Vite build. Update the profile only with a concrete layout, input, or paint check. Keep generated HTML, binaries, PNGs and tool caches out of Git.

Cite Justin Walsh’s [Hylo](https://github.com/thejustinwalsh/hylo) beside derived code or claims and link the exact revision. Send fixes upstream with a regression test.
