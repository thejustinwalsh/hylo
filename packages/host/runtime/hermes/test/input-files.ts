// blitz-dom/page-files.ts for input.sh. A phone's app has no file of the player yet.
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const types: Record<string, string> = { txt: "text/plain", json: "application/json" };
export const filesAt = (paths: readonly string[]) =>
  paths.map((path) => {
    const type = types[path.split(".").at(-1)!] ?? "";
    return new File([readFileSync(path, "utf8") as string], basename(path), { type });
  });
