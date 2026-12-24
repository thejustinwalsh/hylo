#!/usr/bin/env node
import { parseArgs } from "node:util";
import { build, describe } from "./build.ts";
import { record } from "./record.ts";

const usage = `Usage: hylo build [folder] [--out folder] [--name name] [--optimize none|game|all] [--explain trim|allocations] [--shader-seconds N] [--metallib]
       hylo record [folder] [--scripts] [--play script]... [--seconds N] [--check | --replace]

hylo build makes a native macOS app folder from a Vite game. The game's files don't change.
--optimize runs the Hylo optimizer on the game's code, or also on three.js.
--shader-seconds is how long the build runs the app to record its shaders. The default is 4, and 0 records none.
--metallib also compiles the recorded shaders with Xcode's Metal toolchain. This path is not verified yet.
--explain prints which parts of the runtime are kept, or where objects are allocated.

hylo record opens the game to play, and keeps the shaders and pipelines it uses in hylo-shaders/.
Later builds compile everything in that folder. Record as many sessions as you like.
--scripts runs every script in hylo-shaders/ off screen instead of opening a window.
--play runs one script off screen instead of opening a window. Repeat it for more scripts.
--seconds stops the session after that long.
--check writes nothing and fails if the sessions use a pipeline that is not recorded yet.
--replace drops the earlier recordings, for example after a three.js update.`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      name: { type: "string" },
      play: { type: "string", multiple: true },
      seconds: { type: "string" },
      check: { type: "boolean" },
      scripts: { type: "boolean" },
      replace: { type: "boolean" },
      optimize: { type: "string" },
      explain: { type: "string" },
      "shader-seconds": { type: "string" },
      metallib: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, root = ".", ...extra] = positionals;
  if (values.help) console.log(usage);
  else if (extra.length) throw new Error(usage);
  else if (command === "record") {
    const { play = [], seconds, check = false } = values;
    if (check && values.replace) throw new Error(usage);
    if (seconds !== undefined && !(Number(seconds) > 0)) throw new Error(usage);
    const result = await record({
      root,
      play,
      check,
      scripts: !!values.scripts,
      replace: !!values.replace,
      ...(seconds !== undefined && { seconds: Number(seconds) }),
    });
    if (!result.ok) process.exitCode = 1;
  } else if (command === "build") {
    const { out, name, play, optimize = "none", explain, "shader-seconds": seconds } = values;
    if (
      (play?.length ?? 0) > 1 ||
      values.seconds !== undefined ||
      values.check ||
      values.scripts ||
      values.replace
    )
      throw new Error(usage);
    if (seconds !== undefined && !(Number(seconds) >= 0)) throw new Error(usage);
    if (optimize !== "none" && optimize !== "game" && optimize !== "all") throw new Error(usage);
    if (explain !== undefined && explain !== "trim" && explain !== "allocations")
      throw new Error(usage);
    console.log(
      describe(
        await build({
          root,
          optimize,
          ...(out !== undefined && { out }),
          ...(name !== undefined && { name }),
          ...(play && { play: play[0]! }),
          ...(explain && { explain }),
          ...(seconds !== undefined && { shaderSeconds: Number(seconds) }),
          ...(values.metallib && { metallib: true }),
        }),
      ),
    );
  } else throw new Error(usage);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
