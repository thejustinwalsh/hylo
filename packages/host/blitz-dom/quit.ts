import { dlopen } from "bun:ffi";

/**
 * End the process now. `process.exit` first runs the clean-up of each native
 * module, and node-web-audio-api can deadlock there while its sound plays on.
 */
export function quit(code: number): never {
  if (process.platform === "darwin") {
    const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
      _exit: { args: ["i32"], returns: "void" },
    });
    symbols._exit(code);
  }
  if (process.platform === "linux") {
    const { symbols } = dlopen("libc.so.6", { _exit: { args: ["i32"], returns: "void" } });
    symbols._exit(code);
  }
  // Windows has shown no deadlock in the tests, so it exits the usual way.
  return process.exit(code);
}
