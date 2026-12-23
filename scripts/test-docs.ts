import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const cli = "tools/quality/node_modules/.bin/bombadil";
if (!existsSync(cli)) throw new Error("Run bun run setup:quality first.");
execFileSync(
  cli,
  [
    "browser",
    "test",
    "--headless",
    "--time-limit",
    "12s",
    "--exit-on-violation",
    "--no-screenshots",
    pathToFileURL(resolve("docs/index.html")).href,
    "tools/quality/map.spec.ts",
  ],
  { stdio: "inherit", timeout: 90000 },
);
