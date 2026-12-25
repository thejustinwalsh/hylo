// webgpu/host-paths.ts for an app that links its libraries.
import { native } from "./native.ts";
import { linkedLibraries } from "./node.ts";

export const platform = {
  os: native.system,
  backend: native.system === "android" ? "vulkan" : "metal",
} as const;
/** wgpu-bun finds its libraries through the names in node.ts. */
export function configureNativeLibraries(): void {}
export const windowLibrary = () => "window library";
/** Blitz has a library of its own, or is inside wgpu-native (../../one-wgpu). */
export const domLibrary = native.calls?.dom_share_device ? linkedLibraries.wgpu : "DOM library";
