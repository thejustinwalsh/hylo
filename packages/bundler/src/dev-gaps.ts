// Prints the warnings of a build beside a dev server, for each file that Vite serves.
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describeGaps, fileGaps, type Gap, sourceFiles } from "./gaps.ts";
import { phoneGaps } from "./phone-gaps.ts";
import { soundGaps } from "./sounds.ts";

export class DevGaps {
  readonly #root: string;
  readonly #phone: boolean;
  readonly #print: (warning: string) => void;
  readonly #files = new Set<string>();
  /** What each file had when it was last read, by the feature. */
  readonly #known = new Map<string, Set<string>>();
  #timer: NodeJS.Timeout | undefined;

  constructor(root: string, phone: boolean, print = (warning: string) => console.warn(warning)) {
    this.#root = root;
    this.#phone = phone;
    this.#print = print;
    // Vite serves the files in `public` without a plugin.
    const open = join(root, "public");
    for (const file of [
      join(root, "index.html"),
      ...(existsSync(open) ? sourceFiles(open, /^\./) : []),
    ])
      this.served(file);
  }

  /** Vite served the module with this id. The files of one moment are described together. */
  served(id: string): void {
    // One that starts with a zero byte is in no file.
    const file = id.replace(/[?#].*$/, "");
    if (file.startsWith("\0") || /[\\/]node_modules[\\/]/.test(file)) return;
    this.#files.add(file);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#check(), 300);
  }

  /** Vite serves a changed module again, but not the page or a file in `public`. */
  changed(file: string): void {
    if (this.#known.has(this.#name(file))) this.served(file);
  }

  close(): void {
    clearTimeout(this.#timer);
  }

  #name(file: string): string {
    return relative(this.#root, file).replaceAll("\\", "/");
  }

  /** Describes what is new. A warning that a file already had is not repeated after a change. */
  #check(): void {
    const files = [...this.#files].filter(existsSync);
    this.#files.clear();
    // A sound can have another beside it that plays, which soundGaps takes into account.
    const folders = new Set(files.map((file) => dirname(file)));
    const beside = [...folders].flatMap((folder) =>
      readdirSync(folder).map((name) => join(folder, name)),
    );
    const found = [
      ...fileGaps(this.#root, files),
      ...(this.#phone ? phoneGaps(this.#root, files) : []),
      ...soundGaps(this.#root, beside),
    ];
    const fresh: Gap[] = [];
    for (const file of files) {
      const name = this.#name(file);
      const known = this.#known.get(name);
      const gaps = found.filter((gap) => gap.file === name);
      fresh.push(...gaps.filter(({ feature }) => !known?.has(feature)));
      this.#known.set(name, new Set(gaps.map(({ feature }) => feature)));
    }
    for (const warning of describeGaps(fresh)) this.#print(warning);
  }
}
