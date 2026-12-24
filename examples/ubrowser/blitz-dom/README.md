# Run a built web game in a native window

Blitz owns the HTML and CSS, the game's WebGPU canvas renders through wgpu, and μBrowser supplies the browser APIs. The game's source does not change. macOS arm64 only.

```bash
bash ../webgpu/setup.sh
npm --prefix ../webgpu/audio ci --ignore-scripts
npm --prefix ../dom-composition ci --ignore-scripts
cargo build --release --locked
node bake.mjs path/to/dist/index.html
./run.sh path/to/dist/index.html
```

`bake.mjs` runs the page in Chrome and saves each texture that the game paints with Canvas 2D as a PNG. The native canvas only identifies the drawing and loads its PNG. A drawing that was not baked fails with an error.

Options: `--offscreen` composes frames without presenting them, `--play=script.ts` drives the input, `--record=out.mp4` needs ffmpeg, and `--seconds=N` ends the run. Anything that the page or a library logs as an error fails the run.

`css-support.ts` compares Blitz with Chrome for each CSS feature in `css-cases.mjs`. [native-css.mjs](../dom-composition/native-css.mjs) rewrites the CSS that differs.

## Limits

- The document is painted by its own GPU device and copied through memory each frame.
- `backdrop-filter` blurs the document, not the game's pixels behind it.
- Web fonts and other network resources are not loaded.
- One WebGPU canvas per page.
