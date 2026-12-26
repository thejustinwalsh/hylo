// Paints the pages of probe-pages.ts, each in its own process, and prints those that end it or
// lose their picture. The picture itself is not looked at.
//   bun suite.ts <libraries> probe      one page for each fault that we have corrected
//   bun probe-support.ts                all pages, in half a minute on an M4 with five processes
//   bun probe-support.ts <text>         those with the text in their names
// The second and third need the libraries in the environment, as suite.ts sets it. A variable font
// comes from HYLO_PROBE_FONT, with a text that it has in HYLO_PROBE_TEXT, or from the system.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { create, globals } from "../webgpu/binding.ts";
import { platform } from "../webgpu/host-paths.ts";
import type { NativeTexture } from "../webgpu/types/wgpu-bun";
import { DomDocument } from "./dom.ts";
import { corrected, probePages } from "./probe-pages.ts";
import { sharedGpu } from "./shared-gpu.ts";

const file = [process.env.HYLO_PROBE_FONT, "/System/Library/Fonts/SFNS.ttf"].find(
  (path) => path && existsSync(path),
);
const plain = fileURLToPath(import.meta.resolve("three/examples/fonts/ttf/kenpixel.ttf"));
const pages = probePages({
  plain: readFileSync(plain),
  variable: file ? [readFileSync(file), process.env.HYLO_PROBE_TEXT ?? "Hgamb"] : undefined,
});

async function paint(name: string) {
  const { html, width = 400, height = 300 } = pages.get(name)!;
  // The library that apps ship paints only on a device of its wgpu-native.
  const adapter = await create(["backend=" + platform.backend]).requestAdapter();
  const device = await adapter?.requestDevice();
  if (!device || !sharedGpu()) throw new Error("There is no device that Blitz can paint on");
  let lost = false;
  void (device as unknown as GPUDevice).lost.then(() => (lost = true));
  const dom = new DomDocument(`<!doctype html><body style="background:#fff">${html()}`, {
    pixelWidth: width,
    pixelHeight: height,
    scale: 1,
  });
  dom.share(device);
  const { RENDER_ATTACHMENT, COPY_SRC, TEXTURE_BINDING } = globals.GPUTextureUsage;
  const texture = (device as unknown as GPUDevice).createTexture({
    size: [width, height],
    format: "rgba8unorm",
    usage: RENDER_ATTACHMENT | COPY_SRC | TEXTURE_BINDING,
  }) as unknown as NativeTexture;
  // An image can come some frames later.
  for (let i = 0; i < 6; i++) {
    if (dom.paint(i * 16)) dom.layer(0, texture);
    await Bun.sleep(8);
  }
  // A lost device is known only after this.
  await (device as unknown as GPUDevice).queue.onSubmittedWorkDone();
  if (lost) throw new Error("The GPU device is lost");
}

const [option, name] = Bun.argv.slice(2);
if (option === "--page") {
  await paint(name!);
  process.exit(0);
}
const names =
  option === "--corrected"
    ? corrected
    : [...pages.keys()].filter((each) => each.includes(option ?? ""));
const failures: string[] = [];
const queue = [...names];
const work = async () => {
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const start = performance.now();
    const child = Bun.spawn([process.execPath, import.meta.path, "--page", next], {
      stdout: "ignore",
      stderr: "pipe",
      timeout: 60_000,
    });
    const [errors, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    const took = (performance.now() - start) / 1000;
    if (took > 10) console.log(`${next}: ${took.toFixed(1)} s`);
    const lines = errors.split("\n");
    const lost = lines.find((line) => line.includes("not painted"));
    if (!code && !lost) continue;
    const at = lines.findIndex((line) => /panicked at/.test(line));
    const reason = at < 0 ? lines.filter(Boolean).slice(-4) : lines.slice(at, at + 2);
    failures.push(
      code
        ? `${next}: ended with ${child.signalCode ?? code}\n  ${reason.join("\n  ")}`
        : `${next}: ${lost}`,
    );
  }
};
await Promise.all(Array.from({ length: option === "--corrected" ? 2 : 5 }, work));
for (const failure of failures) console.error(failure);
if (!file) console.error("There is no variable font here. HYLO_PROBE_FONT names one");
console.log(`${names.length - failures.length} of ${names.length} pages are painted`);
process.exit(failures.length || !names.length ? 1 : 0);
