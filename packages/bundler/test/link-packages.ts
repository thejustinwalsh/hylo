import { mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

/**
 * Gives a test game the packages in `installed`. Its node_modules is a folder of
 * links, because Bun finds only the first of Vite's temporary config files in a
 * node_modules that is itself a link.
 */
export function linkPackages(installed: string, game: string) {
  const modules = join(game, "node_modules");
  mkdirSync(modules);
  for (const name of readdirSync(installed))
    if (name !== ".vite-temp") symlinkSync(join(installed, name), join(modules, name));
}
