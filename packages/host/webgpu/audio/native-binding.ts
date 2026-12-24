// Preloaded by a run from source on a system whose platform package has its
// own build of the audio binding (HYLO_AUDIO_BINDING). node-web-audio-api would
// load the binary it was published with, which needs a newer glibc.
import { plugin } from "bun";

const binding = process.env.HYLO_AUDIO_BINDING;
if (binding)
  plugin({
    name: "hylo:audio-binding",
    setup(build) {
      build.onLoad({ filter: /node-web-audio-api[\\/]load-native\.js$/ }, () => ({
        loader: "js",
        contents:
          `import { createRequire } from "node:module";\n` +
          `export default createRequire(import.meta.url)(${JSON.stringify(binding)});`,
      }));
    },
  });
