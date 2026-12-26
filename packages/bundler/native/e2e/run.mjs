#!/usr/bin/env node
// The end-to-end test of the packed packages, in two steps around a build.
//
//   node run.mjs prepare --tarballs <folder> --work <folder> --manager npm|bun|none [--inside]
//     Copies the test game to <work> and installs it with the packed main
//     package as a dependency. <work> must be outside this repository, so
//     that nothing resolves from its node_modules.
//     --manager none installs nothing, and --inside copies the packages into
//     <work>, for a build in a container.
//   node run.mjs lint --work <folder>
//     Runs Oxlint there with the plugin of the installed package.
//   (build <work> with the installed command: npx hylo build, or bunx)
//   node run.mjs check --app <folder> --name <name>
//     Runs the app off screen with its play script and checks the report. The
//     build needs --web-address http://127.0.0.1:47150/, where this has a server.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(here, "../../../..");

/** The package.json of the test project: the game, the command, and each platform package from its file. */
export function projectManifest(game, tarballs) {
  const main = tarballs.filter((tarball) => !tarball.platform);
  if (main.length !== 1) throw new Error("Expected one tarball of the main package");
  const file = (tarball) => "file:" + tarball.path.replaceAll("\\", "/");
  // Without these, a package manager would look for the platform packages in
  // the registry, where this version of them does not exist. npm takes them
  // from the overrides. Bun needs them as dependencies of the project.
  const platforms = Object.fromEntries(
    tarballs.filter((tarball) => tarball.platform).map((tarball) => [tarball.name, file(tarball)]),
  );
  return {
    ...game,
    devDependencies: { ...game.devDependencies, [main[0].name]: file(main[0]) },
    optionalDependencies: platforms,
    overrides: platforms,
  };
}

/** The name and kind of a packed package, read from the package.json inside it. */
function describeTarball(path) {
  // By name from its folder: GNU tar reads "D:\\x" as a file on the host "D".
  const text = execFileSync("tar", ["-xOzf", basename(path), "package/package.json"], {
    encoding: "utf8",
    cwd: dirname(path),
  });
  const { name, os } = JSON.parse(text);
  return { path, name, platform: !!os };
}

/** Checks the report that the app prints for the play script of the test game. */
export function checkReport(output) {
  const lines = output.trim().split("\n");
  const script = lines.find((line) => line.startsWith("script: "));
  const report = JSON.parse(lines.at(-1));
  if (report.errors.length) throw new Error("The app reported errors: " + report.errors.join("; "));
  if (!script) throw new Error("The play script printed no result");
  const result = JSON.parse(script.slice(8));
  const [red, green] = result.before;
  const [laterRed, laterGreen] = result.after;
  if (!(green > red + 20) || !(laterRed > laterGreen + 20))
    throw new Error(
      `The backdrop was ${result.before} and then ${result.after}, not green and then pink`,
    );
  if (result.score !== 1 || result.text !== "1")
    throw new Error(`The score is ${result.score} and the page shows ${result.text}, not 1`);
  if (!(report.presented > 0)) throw new Error("The app presented no frame");
  return { ...result, presented: report.presented, target: report.target };
}

/** The web address that the test game is built with. */
export const webAddress = "http://127.0.0.1:47150/";
const picture = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64",
);

/** The game's server. It answers with what it got, and keeps the paths in `seen`. */
export async function startServer(seen, port = Number(new URL(webAddress).port)) {
  const server = createServer(({ method, url, headers }, response) => {
    seen.push(url);
    if (url.endsWith(".png")) response.setHeader("content-type", "image/png").end(picture);
    else if (url.endsWith(".json")) response.end('{ "from": "server" }');
    else response.end(`${method} ${headers.origin ?? "none"}`);
  });
  server.on("upgrade", ({ url, headers }, socket) => {
    seen.push(url);
    const accept = createHash("sha1")
      .update(headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    // One text frame, which is short enough for a length of one byte.
    const text = Buffer.from(`${url} ${headers.origin ?? "none"}`);
    socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text]));
    socket.on("error", () => {});
    // The other side closes first.
    socket.on("data", () => socket.end());
  });
  await new Promise((ready, failed) => {
    server.once("error", failed).listen(port, "127.0.0.1", ready);
  });
  return server;
}

/** Checks what the page and its worker got from the server and from the app's own files. */
export function checkOnline({ page, worker, image }, seen) {
  const { origin } = new URL(webAddress);
  const wanted = {
    origin,
    globalOrigin: origin,
    get: "GET none",
    post: `POST ${origin}`,
    file: "app",
    wholeAddress: "app",
  };
  const socketPath = { page: "/play", worker: "/assets/play" };
  for (const [name, got] of Object.entries({ page, worker }))
    for (const [key, value] of Object.entries({
      ...wanted,
      socket: `${socketPath[name]} ${origin}`,
    }))
      if (got?.[key] !== value)
        throw new Error(
          `The ${name}'s ${key} is ${got?.[key] ?? JSON.stringify(got)}, not ${value}`,
        );
  if (image !== 1) throw new Error("The image did not come from the server");
  const own = seen.find((path) => path.includes("level.json"));
  if (own) throw new Error(`The app asked the server for its own file ${own}`);
}

/** Checks that the packed Oxlint plugin loads and finds what an app cannot do, and nothing in the game. */
export function checkLint(work, run = spawnSync) {
  // Not in the game's folder here, where Oxlint would use it for this repository too.
  const config = {
    jsPlugins: [{ name: "hylo", specifier: "@hylo/bundler/oxlint" }],
    rules: { "hylo/native-app": "error" },
  };
  writeFileSync(join(work, ".oxlintrc.json"), JSON.stringify(config));
  const lint = (file) =>
    run(process.execPath, ["node_modules/oxlint/bin/oxlint", file], {
      cwd: work,
      encoding: "utf8",
    });
  const clean = lint("src");
  if (clean.status !== 0)
    throw new Error("Oxlint failed for the game:\n" + clean.stdout + clean.stderr);
  writeFileSync(join(work, "gap.js"), "navigator.share({});\n");
  const { stdout, stderr } = lint("gap.js");
  rmSync(join(work, "gap.js"));
  if (!/hylo\(native-app\).*navigator\.share/.test(stdout))
    throw new Error("The plugin did not report navigator.share:\n" + stdout + stderr);
}

/** Checks that the system shows the magenta icon of the test game for the app. */
function checkIcon(executable, name) {
  if (process.platform === "darwin" && executable.includes(".app/")) {
    if (!existsSync(join(dirname(executable), "../Resources/icon.icns")))
      throw new Error("The app has no icon");
  } else if (process.platform === "win32") {
    const script = `
      Add-Type -AssemblyName System.Drawing
      $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($env:HYLO_APP).ToBitmap()
      $color = $icon.GetPixel($icon.Width / 2, $icon.Height / 2)
      $info = (Get-Item $env:HYLO_APP).VersionInfo
      @{ color = @($color.R, $color.G, $color.B); title = $info.ProductName; version = $info.FileVersion } | ConvertTo-Json -Compress`;
    const shown = JSON.parse(
      execFileSync("powershell", ["-NoProfile", "-Command", script], {
        encoding: "utf8",
        env: { ...process.env, HYLO_APP: executable },
      }),
    );
    console.log("Windows shows", JSON.stringify(shown));
    const [red, green, blue] = shown.color;
    if (red < 200 || green > 60 || blue < 200) throw new Error("The app has another icon");
    if (shown.title !== name) throw new Error(`The app's title is not ${name}`);
    const { version } = JSON.parse(readFileSync(join(here, "game/package.json"), "utf8"));
    if (shown.version !== version + ".0") throw new Error(`The app's version is not ${version}`);
    const file = readFileSync(executable);
    const subsystem = file.readUInt16LE(file.readUInt32LE(0x3c) + 24 + 68);
    if (subsystem !== 2) throw new Error("The app opens a console window");
  }
}

/** Checks that the app has the licenses of all its parts. */
function checkLicenses(executable) {
  const folder = join(dirname(executable), executable.includes(".app/") ? "../Resources" : ".");
  const text = readFileSync(join(folder, "licenses.txt"), "utf8");
  for (const part of [
    "Hylo",
    "SDL",
    "wgpu-native",
    "\u00b5Browser",
    "Bun",
    "Rust crates",
    "wgpu-bun",
  ])
    if (!text.includes("#\n" + part) && !text.includes(`=\n${part} `))
      throw new Error(`licenses.txt does not have ${part}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tarballs: { type: "string" },
      work: { type: "string" },
      manager: { type: "string" },
      app: { type: "string" },
      inside: { type: "boolean" },
      name: { type: "string" },
    },
  });
  if (positionals[0] === "prepare") {
    const work = resolve(values.work);
    if (!relative(repository, work).startsWith(".."))
      throw new Error(work + " is inside the repository. Choose a folder outside it.");
    const folder = resolve(values.tarballs);
    let tarballs = readdirSync(folder)
      .filter((file) => file.endsWith(".tgz"))
      .map((file) => describeTarball(join(folder, file)));
    mkdirSync(work, { recursive: true });
    if (values.inside) {
      // A build in a container sees only the project, so the packages go into it.
      cpSync(folder, join(work, "tarballs"), { recursive: true });
      tarballs = tarballs.map((tarball) => ({
        ...tarball,
        path: "./tarballs/" + basename(tarball.path),
      }));
    }
    cpSync(join(here, "game"), work, {
      recursive: true,
      filter: (path) => !/node_modules|package-lock\.json$/.test(path),
    });
    const game = JSON.parse(readFileSync(join(here, "game/package.json"), "utf8"));
    writeFileSync(
      join(work, "package.json"),
      JSON.stringify(projectManifest(game, tarballs), null, 2) + "\n",
    );
    const manager = values.manager ?? "npm";
    const install = manager === "bun" ? ["install"] : ["install", "--no-audit", "--no-fund"];
    if (manager !== "none")
      execFileSync(manager, install, {
        cwd: work,
        stdio: ["ignore", "inherit", "inherit"],
        shell: process.platform === "win32",
      });
    console.log(`Installed the test game in ${work} with ${manager}`);
  } else if (positionals[0] === "lint") {
    checkLint(resolve(values.work));
    console.log("Oxlint ran the plugin of the installed package");
  } else if (positionals[0] === "check") {
    const suffix = process.platform === "win32" ? ".exe" : "";
    const name = values.name ?? "game";
    // On macOS the folder has an app bundle, unless the build had --no-app.
    const bundled = join(resolve(values.app), name + ".app/Contents/MacOS", name);
    const executable = existsSync(bundled) ? bundled : join(resolve(values.app), name + suffix);
    if (!existsSync(executable)) throw new Error("There is no app at " + executable);
    checkIcon(executable, name);
    checkLicenses(executable);
    const seen = [];
    const server = await startServer(seen);
    // Not spawnSync, because this process must answer the app.
    const app = spawn(executable, ["--hylo-offscreen"], {
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 120_000,
    });
    let stdout = "";
    app.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    const status = await new Promise((done, failed) => {
      app.once("error", failed).once("close", (code, signal) => done(code ?? signal));
    });
    server.close();
    server.closeAllConnections();
    if (status !== 0) throw new Error(`The app ended with ${status}:\n${stdout}`);
    const result = checkReport(stdout);
    checkOnline(result.online, seen);
    console.log("The app ran its script:", JSON.stringify(result));
  } else throw new Error("usage: run.mjs prepare|lint|check, see the top of the file");
}
