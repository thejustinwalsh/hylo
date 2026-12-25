import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { NativePlatform } from "./platforms.ts";

/** A build replaces its output folder, so it must be new, empty or the output of an earlier build. */
export function checkOutput(out: string, platform: NativePlatform): void {
  if (!existsSync(out)) return;
  const entries = readdirSync(out);
  const { dom } = platform.libraries;
  if (
    entries.length &&
    !existsSync(join(out, "lib", dom)) &&
    !entries.some((entry) => existsSync(join(out, entry, "Contents/Frameworks", dom)))
  )
    throw new Error(out + " is not a native build. Choose another output folder.");
}
