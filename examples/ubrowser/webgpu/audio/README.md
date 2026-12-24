# Native WebAudio for μBrowser

μBrowser can run the WebAudio graph in a Three.js application using the Rust [web-audio-api-rs](https://github.com/orottier/web-audio-api-rs) engine through its [Node-API bindings](https://github.com/ircam-ismm/node-web-audio-api). The host's [provider](provider.ts) supplies the WebAudio constructors to `install`, and μBrowser installs them on both `globalThis` and `window`.

```ts
import { install } from "../../../../packages/ubrowser/core.ts";
import { createHost } from "../host.ts";
import { audio } from "./provider.ts";

const host = createHost();
Object.assign(globalThis, host.globals);
const session = install(host.platform, { ...host.optional, audio });
const THREE = await import("three/webgpu");
const listener = new THREE.AudioListener();
const sound = new THREE.PositionalAudio(listener);
```

The application owns its audio graph and closes its context on shutdown. The [animated scene](scene.ts) attaches a positional source to a rotating three.js torus knot and exercises its native audio device with a zero-filled buffer. The [recorded AOT run](reference.json) on Apple M4 presented 3,600 frames, drove a 48 kHz audio context for 60.56 seconds, kept a positional source playing and retired every acquired texture and view. The offline gain operation returned 128 exact samples of 0.125 in Node and in both Bun execution modes checked by the verification script.

From the Hylo root:

```sh
bun run verify:webgpu:audio
```

After setup, the source example runs with `examples/ubrowser/webgpu/run.sh --audio`. Compile it with `examples/ubrowser/webgpu/build-executable.sh aot audio` and launch the executable at `examples/ubrowser/webgpu/.reports/standalone-aot-audio/hylo-three`. The test opens a real Metal display and a native audio output context. AudioWorklet dynamic module loading still needs separate AOT compatibility testing. Audio decoding, audible device output, media capture, latency, and the WebAudio conformance suite are additional validation work. The native package and its binary dependencies retain their upstream licenses.
