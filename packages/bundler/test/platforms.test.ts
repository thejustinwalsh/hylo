import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findNativeFiles } from "../src/native-files.ts";
import { platformOf, platformPackageName, platforms, versions } from "../src/platforms.ts";
// @ts-expect-error plain JavaScript without types
import { linkedCrates, report, withoutFile } from "../native/licenses.mjs";
// @ts-expect-error plain JavaScript without types
import {
  elfSignature,
  formatOf,
  machoSignature,
  namedFolders,
  peSignature,
  problems,
} from "../native/linkage.mjs";
// @ts-expect-error plain JavaScript without types
import { generate, upToDate } from "../native/packages.mjs";
// @ts-expect-error plain JavaScript without types
import { isPublished, planFor } from "../native/publish.mjs";
// @ts-expect-error plain JavaScript without types
import { needsBuild } from "../native/release-plan.mjs";
// @ts-expect-error plain JavaScript without types
import { checkOnline, checkReport, projectManifest, startServer } from "../native/e2e/run.mjs";
// @ts-expect-error plain JavaScript without types
import { closure, relativeImports, withRelativeUbrowser } from "../native/stage.mjs";
// @ts-expect-error plain JavaScript without types
import { folderOf } from "../native/unpack.mjs";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const linux = platforms.find((platform) => platform.key === "linux-x64")!;

/** An installed main package with the packages of one platform, as npm lays them out. */
function install(platform = linux, { skip = [] as string[] } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "hylo-platforms-")));
  folders.push(root);
  const write = (path: string, text = "") => {
    if (skip.some((part) => path.includes(part))) return;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const main = "node_modules/tool";
  const own = "node_modules/tool-" + platform.key;
  write(
    main + "/package.json",
    JSON.stringify({
      name: "tool",
      optionalDependencies: Object.fromEntries(
        platforms.map(({ key }) => ["tool-" + key, "1.0.0"]),
      ),
    }),
  );
  write(own + "/package.json", "{}");
  for (const file of Object.values(platform.libraries)) write(`${own}/lib/${file}`);
  if (platform.rebuilt) {
    write(`${own}/lib/${platform.wgpuLibraries.shim}`);
    write(`${own}/lib/${platform.audio}`);
  }
  // npm puts a dependency of the platform package beside it or inside it.
  write(`node_modules/${platform.wgpu}/package.json`, "{}");
  for (const file of Object.values(platform.wgpuLibraries))
    write(`node_modules/${platform.wgpu}/lib/${file}`);
  write(`${own}/node_modules/${platform.bun.package}/package.json`, "{}");
  write(`${own}/node_modules/${platform.bun.package}/${platform.bun.executable}`);
  return { root, manifest: join(root, main, "package.json"), own: join(root, own) };
}

describe("platformOf", () => {
  it("finds each supported system by its Node names", () => {
    expect(platforms.map(({ key }) => key)).toEqual([
      "darwin-arm64",
      "linux-x64",
      "steam-x64",
      "linux-arm64",
      "win32-x64",
    ]);
    for (const platform of platforms)
      expect(
        platformOf({
          platform: platform.os,
          arch: platform.cpu,
          glibc: true,
          ...(platform.target && { target: platform.target }),
        }),
      ).toBe(platform);
  });

  it("names the supported systems when the system is not one of them", () => {
    expect(() => platformOf({ platform: "darwin", arch: "x64" })).toThrow(
      "Native builds do not support darwin-x64: wgpu-bun has no native package for it. They support darwin-arm64, linux-x64, linux-arm64, win32-x64.",
    );
    expect(() => platformOf({ platform: "win32", arch: "arm64" })).toThrow("win32-arm64");
  });

  it("refuses Linux without glibc", () => {
    expect(() => platformOf({ platform: "linux", arch: "x64", glibc: false })).toThrow(
      "need glibc",
    );
    expect(platformOf({ platform: "linux", arch: "x64" })).toBe(linux);
  });

  it("gives Windows its own file names", () => {
    const windows = platformOf({ platform: "win32", arch: "x64" });
    expect(windows.libraries.sdl).toBe("SDL3.dll");
    expect(windows.wgpuLibraries.native).toBe("wgpu_native.dll");
    expect(windows.executableSuffix).toBe(".exe");
    expect(windows.bun.executable).toBe("bin/bun.exe");
    expect(linux.libraries.sdl).toBe("libSDL3.so.0");
  });
});

describe("findNativeFiles", () => {
  const system = { platform: "linux", arch: "x64", glibc: true };

  it("finds the libraries, wgpu and Bun of the installed platform package", () => {
    const { manifest, own, root } = install();
    const files = findNativeFiles(manifest, system);
    expect(files.platform).toBe(linux);
    expect(files.libraries).toBe(join(own, "lib"));
    expect(files.wgpu).toBe(join(root, "node_modules/@wgpu-bun/linux-x64/lib"));
    expect(files.bun).toBe(join(own, "node_modules/@oven/bun-linux-x64/bin/bun"));
  });

  it("uses a matching desktop renderer kit without replacing the runtime", () => {
    const mac = { platform: "darwin", arch: "arm64" };
    const platform = platformOf(mac);
    const { manifest, root } = install(platform);
    const kits = join(root, "kits");
    const stock = findNativeFiles(manifest, mac, kits);
    const lib = join(kits, platform.key, "lib");
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, platform.wgpuLibraries.native), "");
    expect(() => findNativeFiles(manifest, mac, kits)).toThrow(/is missing/);
    for (const file of [platform.libraries.window, platform.libraries.sdl])
      writeFileSync(join(lib, file), "");
    const files = findNativeFiles(manifest, mac, kits);
    expect(files.libraries).toBe(lib);
    expect(files.platform.libraries.dom).toBe(platform.wgpuLibraries.native);
    expect(files.shim).toBe(stock.shim);
    expect(files.bun).toBe(stock.bun);
  });

  it("uses the wgpu-native of the platform package for Blitz too, when it has one", () => {
    const { manifest, own } = install(linux, { skip: ["libhylo_blitz_dom"] });
    expect(() => findNativeFiles(manifest, system)).toThrow(/libhylo_blitz_dom\.so is missing/);
    writeFileSync(join(own, "lib/libwgpu_native.so"), "");
    expect(findNativeFiles(manifest, system).platform.libraries).toEqual({
      ...linux.libraries,
      dom: "libwgpu_native.so",
    });
  });

  it("takes the shim and the audio binding from the platform package where it builds them", () => {
    const { manifest, own } = install();
    const files = findNativeFiles(manifest, system);
    expect(files.shim).toBe(join(own, "lib/libwgpu_bun_shim.so"));
    expect(files.audio).toBe(join(own, "lib/node-web-audio-api.linux-x64-gnu.node"));
    const mac = install(platformOf({ platform: "darwin", arch: "arm64" }));
    const other = findNativeFiles(mac.manifest, { platform: "darwin", arch: "arm64" });
    expect(other.shim).toBe(
      join(mac.root, "node_modules/@wgpu-bun/darwin-arm64/lib/libwgpu_bun_shim.dylib"),
    );
    expect(other.audio).toBeUndefined();
    const missing = install(linux, { skip: ["gnu.node"] });
    expect(() => findNativeFiles(missing.manifest, system)).toThrow("gnu.node is missing");
  });

  it("says how to get a platform package that is not installed", () => {
    const { manifest } = install(linux, { skip: ["tool-linux-x64"] });
    expect(() => findNativeFiles(manifest, system)).toThrow(
      /tool-linux-x64 is not installed\. It has the native files for linux-x64 .* without --omit=optional/,
    );
  });

  it("only selects the Steam kit when the x64 Steam profile was requested", () => {
    const steam = platformOf({ ...system, target: "steam" });
    const { manifest, own } = install(steam);
    expect(findNativeFiles(manifest, { ...system, target: "steam" }).libraries).toBe(
      join(own, "lib"),
    );
    expect(() => findNativeFiles(manifest, system)).toThrow("tool-linux-x64 is not installed");
    expect(() => platformOf({ ...system, arch: "arm64", target: "steam" })).toThrow(
      "needs Linux x64",
    );
    const generic = install();
    expect(() => findNativeFiles(generic.manifest, { ...system, target: "steam" })).toThrow(
      "tool-steam-x64 is not installed",
    );
  });

  it("does not look for the package of another system", () => {
    const { manifest } = install();
    expect(() => findNativeFiles(manifest, { platform: "win32", arch: "x64" })).toThrow(
      "tool-win32-x64 is not installed",
    );
    expect(() => findNativeFiles(manifest, { platform: "sunos", arch: "x64" })).toThrow(
      "do not support sunos-x64",
    );
  });

  it("names a library that the package lacks", () => {
    const { manifest } = install(linux, { skip: ["libSDL3"] });
    expect(() => findNativeFiles(manifest, system)).toThrow(/libSDL3\.so\.0 is missing/);
  });

  it("names a missing dependency of the platform package", () => {
    const { manifest } = install(linux, { skip: ["@oven"] });
    expect(() => findNativeFiles(manifest, system)).toThrow("@oven/bun-linux-x64 is not installed");
  });
});

describe("platform packages", () => {
  const files = generate() as Map<string, string>;

  it("are generated from the platform table and the main package", () => {
    for (const [path, text] of files) expect(upToDate(path, text), path).toBe(true);
    expect(upToDate(join(__dirname, "../package.json"), "{}")).toBe(false);
  });

  it("limit each package to its system and pin its dependencies", () => {
    const main = JSON.parse(readFileSync(join(__dirname, "../package.json"), "utf8"));
    for (const platform of platforms) {
      const manifest = JSON.parse(
        readFileSync(join(__dirname, "../platforms", platform.key, "package.json"), "utf8"),
      );
      expect(manifest.name).toBe(platformPackageName(main.name, platform.key));
      expect(manifest.os).toEqual([platform.os]);
      expect(manifest.cpu).toEqual([platform.cpu]);
      expect(manifest.libc).toEqual(platform.os === "linux" ? ["glibc"] : undefined);
      expect(manifest.dependencies).toEqual({
        [platform.bun.package]: versions.bun,
        [platform.wgpu]: versions.wgpu,
      });
      expect(manifest.files).toContain("lib");
      expect(main.optionalDependencies[manifest.name]).toBe(manifest.version);
      expect(manifest.version).toBe(main.version);
    }
    expect(Object.keys(main.optionalDependencies)).toHaveLength(platforms.length);
  });

  it("build against the wgpu version that they depend on", () => {
    const pinned = readFileSync(join(__dirname, "../native/versions.sh"), "utf8");
    expect(pinned).toContain(`WGPU_VERSION=${versions.wgpu}\n`);
    for (const platform of platforms)
      expect(pinned).toMatch(
        new RegExp(
          `WGPU_SHA256_${(platform.target === "steam" ? "linux-x64" : platform.key).replace("-", "_")}=[0-9a-f]{64}\n`,
        ),
      );
  });
});

describe("linkage", () => {
  const dynamic = `
 0x0000000000000001 (NEEDED)             Shared library: [libwgpu_native.so]
 0x0000000000000001 (NEEDED)             Shared library: [libSDL3.so.0]
 0x0000000000000001 (NEEDED)             Shared library: [libc.so.6]
 0x000000000000000e (SONAME)             Library soname: [libhylo_webgpu_window.so]
 0x000000000000001d (RUNPATH)            Library runpath: [$ORIGIN]`;
  const versions = `
  0x0010:   Name: GLIBC_2.2.5  Flags: none  Version: 3
  0x0020:   Name: GLIBC_2.17  Flags: none  Version: 2
  0x0030:   Name: GLIBC_2.4  Flags: none  Version: 4`;

  it("finds the folders of the machine that built a library", () => {
    const bytes = Buffer.from(
      "\0/Users/ann/hylo/src/lib.rs\0/opt/cargo/registry/src/index-1/a/lib.rs\0" +
        "C:\\Users\\ann\\a.rs\0/rustc/ab12/library/core/src/str.rs\0/usr/share/fonts\0" +
        "hylo/packages/host/a.rs\0cargo/registry/src/index-1/b/lib.rs\0/Users/ann/hylo/src/lib.rs",
      "latin1",
    );
    expect(namedFolders(bytes)).toEqual([
      "/Users/ann/hylo/src/lib.rs",
      "/opt/cargo/registry/src/index-1/a/lib.rs",
      "C:\\Users\\ann\\a.rs",
    ]);
  });
  it("reads what an ELF library needs and its newest glibc symbol", () => {
    expect(elfSignature(dynamic, versions)).toEqual([
      "# linkage v1",
      "format elf",
      "needed libSDL3.so.0",
      "needed libc.so.6",
      "needed libwgpu_native.so",
      "rpath $ORIGIN",
      "soname libhylo_webgpu_window.so",
      "glibc 2.17",
    ]);
  });

  it("reads the id, loads, search path and oldest system of a Mach-O library", () => {
    const libraries = `lib.dylib:
\t@rpath/libhylo_webgpu_window.dylib (compatibility version 0.0.0, current version 0.0.0)
\t@rpath/libSDL3.0.dylib (compatibility version 5.0.0, current version 5.4.0)
\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1351.0.0)`;
    const commands = `Load command 9
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform 1
    minos 13.0
      sdk 15.5
Load command 14
          cmd LC_RPATH
      cmdsize 32
         path @loader_path (offset 12)`;
    expect(machoSignature(libraries, commands, true)).toEqual([
      "# linkage v1",
      "format macho",
      "id @rpath/libhylo_webgpu_window.dylib",
      "load /usr/lib/libSystem.B.dylib",
      "load @rpath/libSDL3.0.dylib",
      "rpath @loader_path",
      "minos 13.0",
      "codesign present",
    ]);
  });

  it("reads the imports of a PE library", () => {
    // One section at file offset 0x200 that is mapped at 0x1000, with two imports.
    const bytes = Buffer.alloc(0x400);
    bytes.writeUInt16LE(0x5a4d, 0);
    bytes.writeUInt32LE(0x40, 0x3c);
    bytes.writeUInt32LE(0x4550, 0x40);
    bytes.writeUInt16LE(1, 0x46); // sections
    bytes.writeUInt16LE(240, 0x54); // size of the optional header
    bytes.writeUInt16LE(0x20b, 0x58);
    bytes.writeUInt32LE(0x1000, 0x58 + 112 + 8); // import table
    const section = 0x58 + 240;
    bytes.writeUInt32LE(0x200, section + 8);
    bytes.writeUInt32LE(0x1000, section + 12);
    bytes.writeUInt32LE(0x200, section + 16);
    bytes.writeUInt32LE(0x200, section + 20);
    bytes.writeUInt32LE(0x1100, 0x200 + 12);
    bytes.writeUInt32LE(0x1110, 0x200 + 20 + 12);
    bytes.write("SDL3.dll\0", 0x300, "latin1");
    bytes.write("KERNEL32.dll\0", 0x310, "latin1");
    expect(formatOf(bytes)).toBe("pe");
    expect(peSignature(bytes)).toEqual([
      "# linkage v1",
      "format pe",
      "import kernel32.dll",
      "import sdl3.dll",
    ]);
  });

  it("tells the formats apart", () => {
    expect(formatOf(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))).toBe("elf");
    expect(formatOf(Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))).toBe("macho");
    expect(formatOf(Buffer.from("text"))).toBeUndefined();
  });

  it("reports build paths, a glibc that is too new and a missing signature", () => {
    expect(problems(elfSignature(dynamic, versions), "2.31")).toEqual([]);
    expect(problems(["glibc 2.34"], "2.31")).toEqual([
      "needs glibc 2.34, which is newer than 2.31",
    ]);
    expect(problems(["glibc 2.4"], "2.31")).toEqual([]);
    expect(problems(["rpath /home/runner/work/sdl/lib", "needed /tmp/libx.so"])).toHaveLength(2);
    expect(problems(["load /opt/homebrew/lib/libSDL3.0.dylib"])).toHaveLength(1);
    expect(problems(["load /usr/lib/libSystem.B.dylib", "rpath @loader_path"])).toEqual([]);
    expect(problems(["codesign absent"])).toHaveLength(1);
  });
});

describe("licenses", () => {
  it("gives the text of a license that a crate only names", () => {
    const texts: Record<string, string[]> = {
      cpal: ["  Apache License\n  Version 2.0, January 2004"],
      style: ["Mozilla Public License Version 2.0\n===="],
    };
    const of = (name: string, license: string) => ({ name, version: "1.0.0", license });
    const crates = [of("cpal", "Apache-2.0"), of("style", "MPL-2.0"), of("bare", "MIT")];
    const textsOf = ({ name }: { name: string }) => texts[name] ?? [];
    const text = withoutFile(crates, textsOf, "Permission is granted");
    expect(text).toContain("bare 1.0.0 (MIT)");
    expect(text).toContain("Permission is granted");
    expect(text).not.toContain("cpal 1.0.0");
    expect(() => withoutFile([...crates, of("odd", "GPL-3.0")], textsOf, "")).toThrow("odd");
  });

  const crate = (name: string, kind = "lib", license = "MIT") => ({
    id: name,
    name,
    version: "1.0.0",
    license,
    targets: [{ kind: [kind] }],
  });
  const metadata = {
    packages: [
      crate("root"),
      crate("used"),
      crate("deep"),
      crate("macro", "proc-macro"),
      crate("builder"),
    ],
    resolve: {
      root: "root",
      nodes: [
        {
          id: "root",
          deps: [
            { pkg: "used", dep_kinds: [{ kind: null }] },
            { pkg: "macro", dep_kinds: [{ kind: null }] },
            { pkg: "builder", dep_kinds: [{ kind: "build" }] },
          ],
        },
        { id: "used", deps: [{ pkg: "deep", dep_kinds: [{ kind: "build" }, { kind: null }] }] },
        { id: "deep", deps: [] },
        { id: "macro", deps: [] },
        { id: "builder", deps: [] },
      ],
    },
  };

  it("lists the crates that are linked, not the ones that only build", () => {
    expect(linkedCrates(metadata).map((item: { name: string }) => item.name)).toEqual([
      "deep",
      "used",
    ]);
  });

  it("gives each license text once with the crates that carry it", () => {
    const text = report(linkedCrates(metadata), () => ["Permission is hereby granted\r\n"]);
    expect(text).toContain("deep 1.0.0: MIT\nused 1.0.0: MIT\n");
    expect(text.match(/Permission is hereby granted/g)).toHaveLength(1);
    expect(text).toContain("deep 1.0.0, used 1.0.0");
  });
});

describe("release", () => {
  const notFound = () => {
    throw Object.assign(new Error("failed"), {
      stderr: "npm error code E404\nnpm error 404 Not Found",
    });
  };

  it("asks npm whether a version exists", () => {
    expect(isPublished("tool", "1.0.0", () => '"1.0.0"\n')).toBe(true);
    expect(isPublished("tool", "1.0.0", () => "")).toBe(false);
    expect(isPublished("tool", "1.0.0", notFound)).toBe(false);
    // A failed lookup must not look like a missing version, which would publish.
    expect(() =>
      isPublished("tool", "1.0.0", () => {
        throw Object.assign(new Error("failed"), { stderr: "npm error code ETIMEDOUT" });
      }),
    ).toThrow("failed");
  });

  it("skips private packages and versions that npm has, so a release can run again", () => {
    expect(planFor({ name: "tool", version: "1.0.0", private: true }, () => false)).toBe("private");
    expect(planFor({ name: "tool", version: "1.0.0" }, () => true)).toBe("published");
    expect(planFor({ name: "tool", version: "1.0.0" }, () => false)).toBe("publish");
  });

  it("builds the native libraries only when there is something to publish", () => {
    const manifest = { name: "tool", version: "1.0.0" };
    const plan = (options: object) =>
      needsBuild({ dryRun: false, pending: 0, manifest, published: () => false, ...options });
    expect(plan({})).toBe(true);
    expect(plan({ pending: 2 })).toBe(false);
    expect(plan({ published: () => true })).toBe(false);
    expect(plan({ manifest: { ...manifest, private: true } })).toBe(false);
    expect(plan({ dryRun: true, pending: 2, published: () => true })).toBe(true);
  });

  it("accepts a built package only for this checkout's name and version", () => {
    const main = { name: "tool", version: "1.2.0" };
    expect(folderOf({ name: "tool-win32-x64", version: "1.2.0" }, main)).toBe("win32-x64");
    expect(() => folderOf({ name: "tool-win32-x64", version: "1.1.0" }, main)).toThrow(
      "was built as 1.1.0, but this is 1.2.0",
    );
    expect(() => folderOf({ name: "other-win32-x64", version: "1.2.0" }, main)).toThrow(
      "is not a platform package of tool",
    );
  });
});

describe("the staged main package", () => {
  it("finds relative imports of every form, and no package imports", () => {
    const text = `
      import { a } from "./a.ts";
      import type { B } from "../b/b";
      export * from "./c.mjs";
      import "./side.ts";
      import fs from "node:fs";
      import three from "three";
      const page = new URL("./page.html", import.meta.url);
      const later = await import("./later.ts");`;
    expect(relativeImports(text).sort()).toEqual(
      ["../b/b", "./a.ts", "./c.mjs", "./later.ts", "./page.html", "./side.ts"].sort(),
    );
  });

  it("collects what the entries reach and refuses a path outside the repository", () => {
    const sources: Record<string, string> = {
      "/r/x/entry.ts": 'import "./a.ts"; import type { T } from "../y/types";',
      "/r/x/a.ts": 'import "./entry.ts"; new URL("./page.html", import.meta.url);',
      "/r/x/page.html": "",
      "/r/y/types.d.ts": "",
      "/r/x/unused.ts": "",
      "/r/x/escape.ts": 'import "../../outside.ts";',
    };
    const read = (path: string) => sources[path]!;
    const isFile = (path: string) => path in sources;
    expect(closure("/r", ["x/entry.ts"], read, isFile)).toEqual([
      "x/a.ts",
      "x/entry.ts",
      "x/page.html",
      "y/types.d.ts",
    ]);
    expect(() => closure("/r", ["x/escape.ts"], read, isFile)).toThrow("outside the repository");
    expect(() => closure("/r", ["x/missing.ts"], read, isFile)).toThrow("does not exist");
  });

  it("packs imports of μBrowser by name as relative imports", () => {
    const pack = (text: string) => withRelativeUbrowser("packages/host/webgpu/host.ts", text);
    expect(pack('import { install } from "ubrowser/core";')).toBe(
      'import { install } from "../../ubrowser/core.ts";',
    );
    expect(pack('await import("ubrowser/core")')).toBe('await import("../../ubrowser/core.ts")');
    expect(pack('import "./ubrowser/core";')).toBe('import "./ubrowser/core";');
    expect(() => pack('import "ubrowser/other";')).toThrow("not packed");
  });

  it("includes the host and the files of the platform table", () => {
    const files = closure(join(__dirname, "../../.."), [
      "packages/bundler/src/compile.ts",
      "packages/host/blitz-dom/page.ts",
    ]);
    expect(files).toContain("packages/host/webgpu/native-window.ts");
    expect(files).toContain("packages/ubrowser/core.ts");
    expect(files.every((file: string) => !file.includes("node_modules"))).toBe(true);
  });
});

describe("the end-to-end test", () => {
  it("installs the command and takes every platform package from its file", () => {
    const manifest = projectManifest({ name: "game", devDependencies: { vite: "1.0.0" } }, [
      { path: "/t/main.tgz", name: "main", platform: false },
      { path: "C:\\t\\main-win32-x64.tgz", name: "main-win32-x64", platform: true },
    ]);
    expect(manifest.devDependencies).toEqual({ vite: "1.0.0", main: "file:/t/main.tgz" });
    expect(manifest.overrides).toEqual({ "main-win32-x64": "file:C:/t/main-win32-x64.tgz" });
    expect(manifest.optionalDependencies).toEqual(manifest.overrides);
    expect(() => projectManifest({}, [])).toThrow("one tarball of the main package");
  });

  const report = (errors: string[], presented = 30) =>
    JSON.stringify({ errors, presented, target: "texture 4x4" });
  const script = (before: number[], after: number[], score = 1) =>
    "script: " + JSON.stringify({ before, after, score, text: String(score) });

  it("accepts a green and then pink backdrop with one point", () => {
    const output = ["noise", script([8, 103, 34], [103, 8, 34]), report([])].join("\n");
    expect(checkReport(output)).toMatchObject({ score: 1, presented: 30 });
  });

  it("refuses errors, wrong colors, a wrong score and a run without frames", () => {
    const good = script([8, 103, 34], [103, 8, 34]);
    expect(() => checkReport([good, report(["boom"])].join("\n"))).toThrow("boom");
    expect(() => checkReport(report([]))).toThrow("no result");
    expect(() => checkReport([script([0, 0, 0], [103, 8, 34]), report([])].join("\n"))).toThrow(
      "not green and then pink",
    );
    expect(() => checkReport([script([8, 103, 34], [8, 103, 34]), report([])].join("\n"))).toThrow(
      "not green and then pink",
    );
    expect(() =>
      checkReport([script([8, 103, 34], [103, 8, 34], 2), report([])].join("\n")),
    ).toThrow("not 1");
    expect(() => checkReport([good, report([], 0)].join("\n"))).toThrow("no frame");
  });

  it("checks what the game got from its web address", async () => {
    const seen: string[] = [];
    const server = await startServer(seen, 0);
    const { port } = server.address() as { port: number };
    const at = `http://127.0.0.1:${port}/`;
    const origin = "http://127.0.0.1:47150";
    try {
      const headers = { origin };
      const text = async (path: string, init?: RequestInit) =>
        (await fetch(at + path, init)).text();
      const answered = {
        origin,
        globalOrigin: origin,
        get: await text("api/get"),
        post: await text("api/post", { method: "POST", headers }),
        // Node's WebSocket sends no origin.
        socket: await new Promise((done) => {
          const socket = new WebSocket(at.replace("http", "ws") + "play");
          socket.onmessage = ({ data }) => (done(data), socket.close());
        }),
        file: "app",
        wholeAddress: "app",
      };
      expect(answered.socket).toBe("/play none");
      const page = { ...answered, socket: `/play ${origin}` };
      const worker = { ...answered, socket: `/assets/play ${origin}` };
      const good = { page, worker, image: 1 };
      expect(() => checkOnline(good, seen)).not.toThrow();
      expect(() => checkOnline({ ...good, worker: "gone" }, seen)).toThrow("The worker's origin");
      expect(() => checkOnline({ ...good, page: answered }, seen)).toThrow("socket is /play none");
      expect(() => checkOnline({ ...good, worker: page }, seen)).toThrow("worker's socket");
      expect(() => checkOnline({ ...good, image: 0 }, seen)).toThrow("image");
      expect(() => checkOnline(good, [...seen, "/level.json"])).toThrow("its own file");
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});

describe("a build in a container", () => {
  it("forwards the build's arguments without the folder, --out and --target", async () => {
    const { forwarded } = await import("../src/container.ts");
    expect(
      forwarded(
        "build game --target linux-x64 --out=app --name x --no-aot --play play.ts --out y".split(
          " ",
        ),
      ),
    ).toEqual(["--name", "x", "--no-aot", "--play", "play.ts"]);
    expect(
      forwarded([
        "build",
        ".",
        "--title=A b",
        "--container-input",
        ".env",
        "--container-input=packages/game/.npmrc",
      ]),
    ).toEqual(["--title=A b"]);
    expect(forwarded(["build", "game", "--target", "steam"])).toEqual([]);
    expect(forwarded(["build", "game", "--target", "steam", "--aot", "--optimize", "all"])).toEqual(
      ["--aot", "--optimize", "all"],
    );
  });

  it("keeps a workspace package's built inputs while excluding host dependencies and app output", async () => {
    const { gameArchiveArgs } = await import("../src/container.ts");
    const stage = mkdtempSync(join(tmpdir(), "hylo-pack-inputs-"));
    folders.push(stage);
    const root = join(stage, "game");
    for (const name of [
      "dist/app.js",
      "dist-steam/binary",
      "packages/first/dist/module.js",
      "packages/first/node_modules/dependency/index.js",
      "package-lock.json",
      ".env.production",
      "packages/first/.NPMRC",
      "packages/first/.env.local",
      "packages/first/test.key",
      ".ssh/config",
    ]) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "");
    }
    const archive = join(stage, "game.tar");
    const args = gameArchiveArgs(root, archive);
    expect(args).toContain("--no-xattrs");
    if (process.platform === "darwin") expect(args).toContain("--no-mac-metadata");
    execFileSync("tar", args);
    const entries = execFileSync("tar", ["-tf", archive], { encoding: "utf8" });
    expect(entries).toContain("packages/first/dist/module.js");
    expect(entries).toContain("package-lock.json");
    expect(entries).not.toContain("node_modules");
    expect(entries).not.toContain("dist/app.js");
    expect(entries).not.toContain("dist-steam");
    expect(entries).not.toMatch(/\.env|\.NPMRC|test\.key|\.ssh/);

    const { containerInputArchiveArgs } = await import("../src/container.ts");
    const chosen = containerInputArchiveArgs(root, archive, [
      ".env.production",
      "packages/first/.NPMRC",
    ]);
    execFileSync("tar", chosen);
    const combined = execFileSync("tar", ["-tf", archive], { encoding: "utf8" });
    expect(combined).toContain(".env.production");
    expect(combined).toContain("packages/first/.NPMRC");
    expect(combined).not.toMatch(/\.env\.local|test\.key|\.ssh/);
    expect(() => containerInputArchiveArgs(root, archive, ["package-lock.json"])).toThrow(
      /env file/,
    );
    expect(() => containerInputArchiveArgs(root, archive, [".env.missing"])).toThrow(
      /regular file/,
    );
  });

  it("replaces an earlier build, also one without a library for Blitz", async () => {
    const { checkOutput } = await import("../src/output.ts");
    for (const [index, lib] of ["lib", "Game.app/Contents/Frameworks"].entries()) {
      const out = mkdtempSync(join(tmpdir(), "hylo-output-"));
      folders.push(out);
      const platform = platforms[index]!;
      mkdirSync(join(out, lib), { recursive: true });
      expect(() => checkOutput(out, platform)).toThrow("not a native build");
      writeFileSync(join(out, lib, platform.libraries.window), "");
      checkOutput(out, platform);
    }
  });

  it("keeps a folder that no build made", async () => {
    const { buildInContainer } = await import("../src/container.ts");
    const root = mkdtempSync(join(tmpdir(), "hylo-output-"));
    folders.push(root);
    writeFileSync(join(root, "game.ts"), "");
    const build = { root, target: "linux-x64", out: root, arguments: [] } as const;
    expect(() => buildInContainer(build)).toThrow(root);
    expect(readFileSync(join(root, "game.ts"), "utf8")).toBe("");
  });

  it("keeps the previous app through a failed or incomplete Docker copy", async () => {
    const { publishContainerOutput } = await import("../src/container.ts");
    const root = mkdtempSync(join(tmpdir(), "hylo-output-"));
    folders.push(root);
    const out = join(root, "game");
    const library = join("lib", linux.libraries.window);
    mkdirSync(join(out, "lib"), { recursive: true });
    writeFileSync(join(out, library), "previous library");
    expect(() =>
      publishContainerOutput(out, linux, () => {
        throw new Error("copy failed");
      }),
    ).toThrow("copy failed");
    expect(() => publishContainerOutput(out, linux, () => {})).toThrow("complete native app");
    expect(readFileSync(join(out, library), "utf8")).toBe("previous library");
    publishContainerOutput(out, linux, (app) => {
      mkdirSync(join(app, "lib"));
      writeFileSync(join(app, library), "new library");
    });
    expect(readFileSync(join(out, library), "utf8")).toBe("new library");
  });

  it("installs by the game's lock file and builds for the target's CPU", async () => {
    const { containerCommands } = await import("../src/container.ts");
    const commands = containerCommands(
      { root: ".", target: "linux-arm64", out: "/tmp/app", arguments: ["--title", "It's"] },
      { image: "i", container: "c", context: "x", playwright: "1.2.3" },
    );
    expect(commands.image).toContain("linux/arm64");
    expect(commands.image.find((arg) => arg.endsWith(".Dockerfile"))).toMatch(
      /linux-build\.Dockerfile$/,
    );
    expect(commands.create).not.toContain("HYLO_NATIVE_TARGET=steam");
    expect(commands.image).toContain("PLAYWRIGHT_VERSION=1.2.3");
    expect(commands.create.slice(0, 7)).toEqual([
      "create",
      "--platform",
      "linux/arm64",
      "--name",
      "c",
      "i",
      "sh",
    ]);
    expect(commands.create.at(-1)).toContain("npm ci");
    expect(commands.create.at(-1)).toContain(
      `'hylo' 'build' '.' '--out' '/out' '--title' 'It'\\''s'`,
    );
    expect(commands.copyOut()).toEqual(["cp", "c:/out/.", "/tmp/app"]);
  });

  it("uses the same pinned Steam SDK for compiling the game and its native kit", async () => {
    const { containerCommands } = await import("../src/container.ts");
    const commands = containerCommands(
      { root: ".", target: "steam", out: "/tmp/steam", arguments: ["--no-aot"] },
      { image: "steam", container: "c", context: "x", playwright: "1.2.3" },
    );
    expect(commands.image).toContain("linux/amd64");
    expect(commands.create).toContain("HYLO_NATIVE_TARGET=steam");
    expect(commands.create.at(-1)).toContain("'--no-aot'");
    const dockerfile = commands.image[commands.image.indexOf("--file") + 1]!;
    expect(dockerfile).toMatch(/steam-build\.Dockerfile$/);
    const runtime = readFileSync(dockerfile, "utf8")
      .split("\n")
      .find((line) => line.startsWith("FROM registry.gitlab.steamos.cloud/"));
    expect(runtime).toMatch(/steamrt4\/sdk@sha256:[0-9a-f]{64}$/);
    const nativeImages = readFileSync(join(__dirname, "../native/linux-image.sh"), "utf8");
    const registry = /^registry=(.+)$/m.exec(nativeImages)?.[1];
    const nativeRuntime = /4-linux\/amd64\) base="\$registry(\/[^"]+)"/.exec(nativeImages)?.[1];
    expect(registry).toBeDefined();
    expect(nativeRuntime).toBeDefined();
    expect(runtime).toBe(`FROM ${registry}${nativeRuntime}`);
  });

  it("rejects a Steam build without the explicit receipt from the game's installed Hylo", async () => {
    const { containerCommands } = await import("../src/container.ts");
    const commands = containerCommands(
      { root: ".", target: "steam", out: "/tmp/steam", arguments: [] },
      { image: "steam", container: "c", context: "x", playwright: "1.2.3" },
    );
    const script = commands.create.at(-1)!;
    const check = /'node' '-e' '(.*)' '\/out\/hylo-steam\.json'$/s
      .exec(script)![1]!
      .replaceAll("'\\''", "'");
    const stage = mkdtempSync(join(tmpdir(), "hylo-receipt-"));
    folders.push(stage);
    const file = join(stage, "hylo-steam.json");
    const verify = () => spawnSync(process.execPath, ["-e", check, file], { encoding: "utf8" });
    expect(verify().stderr).toContain("Update Hylo in the game.");
    writeFileSync(file, JSON.stringify({ target: "linux-x64" }));
    expect(verify().status).toBe(1);
    writeFileSync(file, JSON.stringify({ target: "steam", runtime: "steamrt4" }));
    expect(verify().status).toBe(0);
  });
});
