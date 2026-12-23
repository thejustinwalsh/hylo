import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const output = resolve(root, ".reports/optimizer-package");
mkdirSync(output, { recursive: true });
const stage = mkdtempSync(join(output, "build-"));
const source = join(stage, "src");
const packageRoot = join(stage, "package");

try {
  const components = ["core", "oracle-strada", "plugin-vite", "plugin-bun"];
  for (const component of components) {
    cpSync(join(root, "packages", component, "src"), join(source, component), {
      recursive: true,
      filter: (path) => !path.endsWith(".tsbuildinfo"),
    });
  }

  // The public checkout uses workspace package names. The distributable embeds
  // those four source trees and uses relative imports between them.
  for (const component of components.slice(1)) {
    const dir = join(source, component);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".ts")) continue;
      const path = join(dir, name);
      const text = readFileSync(path, "utf8")
        .replaceAll('"@hylo/core"', '"../core/index.ts"')
        .replaceAll('"@hylo/oracle-strada"', '"../oracle-strada/index.ts"');
      writeFileSync(path, text);
    }
  }

  const manifest = {
    name: "hylo-optimizer",
    version,
    description:
      "Experimental TypeScript and JavaScript optimizer with Vite, Rollup and Bun adapters.",
    license: "MIT",
    type: "module",
    repository: {
      type: "git",
      url: "git+https://github.com/thejustinwalsh/hylo.git",
    },
    engines: { node: ">=22" },
    main: "./dist/core/index.js",
    types: "./dist/core/index.d.ts",
    exports: Object.fromEntries(
      [
        [".", "core"],
        ["./vite", "plugin-vite"],
        ["./bun", "plugin-bun"],
        ["./oracle", "oracle-strada"],
      ].map(([key, component]) => [
        key,
        {
          types: `./dist/${component}/index.d.ts`,
          import: `./dist/${component}/index.js`,
        },
      ]),
    ),
    files: ["dist", "README.md", "LICENSE", "ATTRIBUTION.md"],
    dependencies: { typescript: "5.9.3" },
    peerDependencies: { vite: "^7.0.0", rollup: "^4.0.0", "@types/bun": "^1.1.0" },
    peerDependenciesMeta: {
      vite: { optional: true },
      rollup: { optional: true },
      "@types/bun": { optional: true },
    },
  };
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(join(packageRoot, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  for (const file of ["LICENSE", "ATTRIBUTION.md"])
    cpSync(join(root, file), join(packageRoot, file));
  cpSync(join(root, "docs", "optimizer-package.md"), join(packageRoot, "README.md"));
  writeFileSync(
    join(stage, "tsconfig.json"),
    JSON.stringify(
      {
        extends: join(root, "tsconfig.base.json"),
        compilerOptions: {
          rootDir: source,
          outDir: join(packageRoot, "dist"),
          emitDeclarationOnly: false,
          rewriteRelativeImportExtensions: true,
          sourceMap: false,
          typeRoots: [
            join(root, "node_modules", "@types"),
            join(root, "packages", "plugin-bun", "node_modules", "@types"),
          ],
          types: ["node", "bun"],
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    ),
  );
  execFileSync(
    process.execPath,
    [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", join(stage, "tsconfig.json")],
    { stdio: "inherit" },
  );

  const packed = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", output], {
      cwd: packageRoot,
      encoding: "utf8",
    }),
  );
  console.log(relative(root, join(output, packed[0].filename)));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
