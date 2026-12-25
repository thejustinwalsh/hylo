import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { NativePlatform } from "./platforms.ts";

/** A build replaces its output folder, so it must be new, empty or the output of an earlier build. */
export function checkOutput(out: string, platform: NativePlatform): void {
  if (!existsSync(out)) return;
  const entries = readdirSync(out);
  // Every app has this library. Blitz can be in the one of wgpu-native.
  const { window } = platform.libraries;
  if (
    entries.length &&
    !existsSync(join(out, "lib", window)) &&
    !entries.some((entry) => existsSync(join(out, entry, "Contents/Frameworks", window)))
  )
    throw new Error(out + " is not a native build. Choose another output folder.");
}
