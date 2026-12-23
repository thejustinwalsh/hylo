import { compile, parseOptions } from "./native.ts";

const [, , mode, ...args] = process.argv;
if (mode === "--help" || args.includes("--help")) {
  console.log(
    "bun run native-build|native-run --entry file.ts [--entry-name main] [--native-out-dir dir] [--native-expected integer]",
  );
} else {
  try {
    if (mode !== "build" && mode !== "run") throw new Error("Choose build or run.");
    compile(mode, parseOptions(args));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
