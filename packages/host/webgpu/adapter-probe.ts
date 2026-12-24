// Prints the kind of adapter that an app would get on this machine, as JSON,
// or null for none. It opens no window. The bundler runs it before the
// recording run of a build.
import "./wgpu-source.ts";
import { create } from "./binding.ts";
import { configureNativeLibraries, platform } from "./host-paths.ts";

configureNativeLibraries();
let found: { type: string; name: string } | null = null;
try {
  const adapter = await create(["backend=" + platform.backend]).requestAdapter();
  const info = adapter?.info as { type?: string; description?: string; device?: string } | undefined;
  if (info) found = { type: info.type ?? "unknown", name: info.description || info.device || "" };
} catch {
  // No driver, or no loader for one.
}
console.log(JSON.stringify(found));
process.exit(0);
