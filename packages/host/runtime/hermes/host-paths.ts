// webgpu/host-paths.ts for an app that links its libraries.
import { native } from "./native.ts";

export const platform = {
  os: native.system,
  backend: native.system === "android" ? "vulkan" : "metal",
} as const;
/** wgpu-bun finds its libraries through the names in node.ts. */
export function configureNativeLibraries(): void {}
export const windowLibrary = () => "window library";
export const domLibrary = "DOM library";
