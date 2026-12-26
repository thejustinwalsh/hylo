// Checks the images that the document gets from the network, with a server on this computer.
import { create, encodePng, globals, readTexture } from "../webgpu/binding.ts";
import { platform } from "../webgpu/host-paths.ts";
import type { NativeTexture } from "../webgpu/types/wgpu-bun";
import { DomDocument, DomElement } from "./dom.ts";
import { ImageElement } from "./media.ts";
import { sharedGpu } from "./shared-gpu.ts";

Object.assign(globalThis, { location: new URL("http://page.test/") });
let failed = 0;
function same(name: string, value: unknown, expected: unknown): void {
  const [got, want] = [JSON.stringify(value), JSON.stringify(expected)];
  if (got === want) return;
  failed++;
  console.error(`${name}\n  expected: ${want}\n  got:      ${got}`);
}

const square = (...color: number[]) =>
  encodePng(new Uint8Array(Array.from({ length: 64 }, () => [...color, 255]).flat()), 8, 8, {
    format: "rgba8unorm",
  }) as Uint8Array<ArrayBuffer>;
const [red, blue] = [square(255, 0, 0), square(0, 0, 255)];
/** How often each path was asked for. */
const asked: Record<string, number> = {};
const held = Promise.withResolvers<void>();
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const path = new URL(request.url).pathname;
    asked[path] = (asked[path] ?? 0) + 1;
    if (path.startsWith("/red")) return new Response(red);
    if (path.startsWith("/blue")) return new Response(blue);
    if (path === "/named-page") return new Response(blue, { headers: { "content-type": "text/html" } });
    if (path === "/page") return new Response("<p>", { headers: { "content-type": "text/html" } });
    if (path === "/broken") return new Response(red.slice(0, 40));
    if (path === "/slow") return held.promise.then(() => new Response(red));
    return new Response("", { status: 404 });
  },
});
const at = (path: string) => `http://127.0.0.1:${server.port}/${path}`;

const adapter = sharedGpu()
  ? await create(["backend=" + platform.backend]).requestAdapter()
  : undefined;
if (adapter === null) throw new Error(`There is no ${platform.backend} adapter`);
const device = await adapter?.requestDevice();
const size = 60;
function open(body: string, head = ""): DomDocument {
  const html = `<!doctype html><head><style>body{margin:0}img,div{display:block;width:20px;height:10px}</style>${head}</head><body>${body}</body>`;
  const document = new DomDocument(
    html,
    { pixelWidth: size, pixelHeight: size, scale: 1 },
    (owner, handle, tag) =>
      tag === "img" ? new ImageElement(owner, handle) : new DomElement(owner, handle),
  );
  if (device) document.share(device);
  return document;
}
/** The color in the middle of each row of 10 pixels. */
async function rows(document: DomDocument, count: number): Promise<string[]> {
  let pixels: Uint8Array = new Uint8Array(size * size * 4);
  if (device) {
    const { RENDER_ATTACHMENT, COPY_SRC, TEXTURE_BINDING } = globals.GPUTextureUsage;
    const texture = (device as unknown as GPUDevice).createTexture({
      size: [size, size],
      format: "rgba8unorm",
      usage: RENDER_ATTACHMENT | COPY_SRC | TEXTURE_BINDING,
    }) as unknown as NativeTexture;
    document.layer(0, texture);
    ({ pixels } = await readTexture(device, texture));
    texture.destroy();
  } else document.layer(0, pixels);
  const names: Record<string, string> = { "255,0,0": "red", "0,0,255": "blue" };
  return Array.from({ length: count }, (_, row) => {
    const start = ((row * 10 + 5) * size + 10) * 4;
    return names[pixels.slice(start, start + 3).join()] ?? "none";
  });
}
/** Paint until the document has nothing new for a while. */
async function settle(document: DomDocument): Promise<void> {
  for (let quiet = 0; quiet < 15; quiet++) {
    if (document.paint(performance.now())) quiet = 0;
    await Bun.sleep(16);
  }
}

// An element, a background, and both with one address.
{
  const document = open(
    `<img id=a src="${at("red.png")}"><div style="background:url(${at("blue.png")})"></div><div style="background:url(${at("red.png")})"></div><div id=late></div>`,
  );
  const image = document.getElementById("a") as ImageElement;
  const events: string[] = [];
  for (const type of ["load", "error"]) image.addEventListener(type, () => events.push(type));
  same("a first paint does not wait", document.paint(0) > 0, true);
  await settle(document);
  same("the colors", await rows(document, 3), ["red", "blue", "red"]);
  same("the events", [events, image.naturalWidth], [["load"], 8]);
  same("one request for each address", [asked["/red.png"], asked["/blue.png"]], [1, 1]);
  document.getElementById("late")!.style.backgroundImage = `url(${at("blue-late.png")})`;
  await settle(document);
  // It is there without any other change of the page.
  same("a later background", await rows(document, 4), ["red", "blue", "red", "blue"]);
  document.close();
}
// A script gives an image its address before or after it is in the page.
{
  const document = open("");
  const data = "data:image/png;base64," + Buffer.from(blue).toString("base64");
  for (const url of [at("red-3.png"), data])
    for (const first of [true, false]) {
      const image = document.createElement("img") as ImageElement;
      if (first) image.src = url;
      document.body.append(image);
      if (!first) image.src = url;
    }
  await settle(document);
  same("images of a script", await rows(document, 4), ["red", "red", "blue", "blue"]);
  document.close();
}
// What does not load leaves the rest alone, and a stylesheet does not keep the page from showing.
{
  const document = open(
    `<img id=a src="${at("missing.png")}"><img src="${at("page")}"><img src="${at("red-2.png")}"><img src="${at("named-page")}">`,
    `<link rel=stylesheet href="${at("a.css")}">`,
  );
  const image = document.getElementById("a") as ImageElement;
  const events: string[] = [];
  for (const type of ["load", "error"]) image.addEventListener(type, () => events.push(type));
  await settle(document);
  const shown = await rows(document, 4);
  same("the others show", [shown.includes("red"), shown.includes("blue")], [true, true]);
  same("an error", events, ["error"]);
  same("no request for a stylesheet", asked["/a.css"], undefined);
  document.close();
}
// More files at once than threads decode, with a broken one between them.
{
  const many = Array.from({ length: 40 }, (_, index) => at(index === 20 ? "broken" : `red-many-${index}`));
  const document = open(many.map((url) => `<div style="background:url(${url})"></div>`).join(""));
  await settle(document);
  // The last four are in the window then.
  for (const element of document.querySelectorAll("div").slice(0, 36)) element.remove();
  await settle(document);
  same("the last of many", await rows(document, 4), ["red", "red", "red", "red"]);
  document.close();
}
// A file that comes after its page is gone.
{
  const document = open(`<div style="background:url(${at("slow")})"></div>`);
  document.paint(0);
  while (!asked["/slow"]) await Bun.sleep(5);
  document.close();
  held.resolve();
  await Bun.sleep(50);
}

await server.stop(true);
console.log(failed ? `${failed} download checks failed` : "The document gets its images from the network");
process.exit(failed ? 1 : 0);
