// The player's own files, as the page gets them.
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";

/** The file is read when the page asks for its content. */
export function fileAt(path: string, root?: string): File {
  const content = Bun.file(path);
  const { mtimeMs } = statSync(path);
  const file = new File([content], basename(path), {
    type: content.type.split(";")[0]!,
    lastModified: Math.trunc(mtimeMs),
  });
  const place = root === undefined ? "" : relative(dirname(root), path).replaceAll("\\", "/");
  return Object.defineProperty(file, "webkitRelativePath", { value: place });
}
/** The files at the paths, and with `folders` those inside of folders too. */
export function filesAt(paths: readonly string[], folders = false): File[] {
  const inside = (path: string, root: string): File[] =>
    statSync(path).isDirectory()
      ? readdirSync(path).flatMap((name) => inside(join(path, name), root))
      : [fileAt(path, root)];
  return paths.flatMap((path) => {
    if (folders) return inside(path, path);
    return statSync(path).isDirectory() ? [] : [fileAt(path)];
  });
}
