import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

const beside = dirname(process.execPath);
// In a macOS app the executable is in Contents/MacOS, and Apple's signing
// needs the libraries and the other files in folders of their own.
const contents = dirname(beside);
const bundled = existsSync(join(contents, "Info.plist"));

/** The folders of a built app. */
export const appFolders = bundled
  ? {
      libraries: join(contents, "Frameworks"),
      resources: join(contents, "Resources/web"),
      shaders: join(contents, "Resources/shaders"),
    }
  : {
      libraries: join(beside, "lib"),
      resources: join(beside, "resources"),
      shaders: join(beside, "shaders"),
    };
