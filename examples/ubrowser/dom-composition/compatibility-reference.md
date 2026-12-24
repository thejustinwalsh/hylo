# Match-3D.js native compatibility scan

[Match-3D.js](https://github.com/fecolinhares/match-3djs/tree/ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b) is an MIT-licensed Three.js and Vite game with a hand-built HTML HUD, menu and touch controls. This scan is pinned to `ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b`. It examined the entry HTML, UI CSS, and seven JavaScript files. It did not run the game or inspect its audio sources or assets.

| Area | Warning sites | What the game requires |
| --- | ---: | --- |
| Graphics | 3 | Three.js `WebGLRenderer`, plus two Canvas 2D contexts used to draw textures. [Renderer source](https://github.com/fecolinhares/match-3djs/blob/ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b/src/render/SceneManager.js#L26) |
| DOM | 91 | Element construction, queries, HTML and style mutations. The menu and HUD are built in JavaScript. [HUD source](https://github.com/fecolinhares/match-3djs/blob/ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b/src/ui/HUD.js#L65) |
| Browser services | 14 | `localStorage` for high scores, plus `matchMedia` and `navigator.maxTouchPoints` for layout and input choices. Some detections are guarded by fallbacks. [Game setup](https://github.com/fecolinhares/match-3djs/blob/ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b/src/main.js#L41) |
| HTML entry | 1 | The HTML contains a mount element. JavaScript creates and inserts the visible canvas, so the check for one static `<canvas>` warns. [Entry HTML](https://github.com/fecolinhares/match-3djs/blob/ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b/index.html#L43) |
| CSS profile | 339 | 308 declarations or values, 16 selectors, and 15 at-rules. The HUD uses custom properties, gradients, transforms, keyframe animation, media queries, and backdrop blur. [UI styles](https://github.com/fecolinhares/match-3djs/blob/ff65710eaf82dd91a4f8e12928fa6fd7cf336d2b/src/ui/ui.css#L376) |

ESLint 10.17.0 reported 448 warnings and zero errors. Oxlint 1.99.0 produced the same 108 JavaScript warnings at the same source locations with identical messages. These are occurrences in the inspected files, with several occurrences per capability. The counts do not measure how much of the game runs. The stylesheet checks indicate what is outside Hylo's tested profile. Blitz's broader support is tracked in its [Web Platform Tests](https://blitz.is/wpt).

To reproduce from the reference checkout, use the installed tool paths and configurations from this example. Pass these paths to ESLint: `index.html`, `src/ui/ui.css`, `src/main.js`, `src/ui/HUD.js`, `src/ui/Menu.js`, `src/ui/TouchControls.js`, `src/input/InputManager.js`, `src/render/SceneManager.js`, and `src/render/PostFX.js`. Pass the seven `.js` paths to Oxlint. Both tools can emit JSON output using `--format json`.
