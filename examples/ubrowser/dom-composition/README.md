# One HTML document with a native canvas

The [Vite input](index.html) is ordinary HTML. Its unnamed `<canvas>` sits in a flex layout beside a score, with an ordinary positioned button over the canvas. Blitz lays out the emitted Vite HTML, finds the single `canvas` node, and paints a real wgpu texture into its content box through its [widget mechanism](https://github.com/DioxusLabs/blitz/tree/main/examples/wgpu_texture). The game texture and controls share the same paint order and hit testing. No named UI layer or second document is needed.

On Apple M4/Metal, the checked canvas was 196 × 128 CSS pixels before resize and 292 × 128 CSS pixels after resize at 2× device scale. Readback showed the green button over the red GPU texture, and the blue document background beyond the texture. After changing the score text and parent class, the former button location painted the canvas and hit-tested to it. Chromium agreed on geometry, focus and hit targets and executed the [actual Vite game module](game.mjs) through a button click. The fixture sets `box-sizing: border-box` explicitly because the engines size the unnormalized button differently.

## Run

```sh
bun run test:dom-composition
npm --prefix examples/ubrowser/dom-composition run test:browser
```

The first command installs the optional locked npm tools, runs the checker and plugin tests, builds the Vite fixture, and renders its emitted HTML offscreen through the optional pinned Rust stack. The render test requires a wgpu compute-capable adapter and writes verified screenshots to `.reports/blitz-dom-composition/`. The browser test uses local Chrome on macOS. Set `HYLO_CHROME` to another Chromium executable, or install the matching Playwright browser separately.

## Check a native Vite document

Blitz publishes [Web Platform Test results](https://blitz.is/wpt). The [checker](native-check.mjs) applies an explicit experimental profile for this project and gives file, line, column, and reason for unverified HTML elements, canvas counts, stylesheets, selectors, declarations, and values. It checks static markup and CSS. Runtime JavaScript DOM compatibility is validated separately through exercised calls.

Use `npm run check` from this directory for the CLI, or enable the same checker in [Vite](vite.config.mjs). The [plugin](vite-native-check.mjs) checks the emitted HTML and local stylesheets after Vite writes them, including assets produced by CSS imports. The same package can be used as a library by importing `checkNativeDocument`.

The GPU test applies the corresponding text and class mutations to Blitz through its Rust API. Running the Vite JavaScript inside the native host still requires a JS-to-Blitz document bridge. This test composites an offscreen texture on the compositor's own device. Connecting a JavaScript WebGPU renderer to that device and presenting through the SDL host are the next native integration tests. The Vite plugin and CLI currently verify the document profile. Native packaging and GitHub Actions can use the same checker when the runtime is wired.

## Compatibility warnings in the editor and CI

[The ESLint config](eslint.config.mjs) enables `hylo/native-runtime` for JavaScript and `hylo/document-profile` for HTML and CSS. The [Oxlint config](.oxlintrc.json) enables the same `native-runtime` rule for JavaScript and TypeScript. Use the project's normal TypeScript language configuration with ESLint when needed. Both configurations emit warnings. Run Oxlint on script files and use `node native-check.mjs --warn index.html styles.css` for HTML and CSS, or use ESLint for all three. Vite supports `nativeDocumentCheck({ severity: "warn" })` when the browser build should continue with compatibility findings.

The JavaScript rule checks recognizable calls and bindings, including Three.js WebGL constructors, explicit Canvas 2D contexts, DOM access, and browser services. It recognizes direct calls and simple `const` bindings. Dynamic access, arbitrary aliases, and behavior across imports still need runtime tests. The HTML/CSS rule uses the same profile as the CLI and Vite adapter. Pass linked CSS as separate inputs in ESLint. The Vite and document CLI checks also resolve local stylesheet links.

[The Match-3D.js scan](compatibility-reference.md) exercises a real DOM HUD and shows which requirements fall outside the currently verified native build.
