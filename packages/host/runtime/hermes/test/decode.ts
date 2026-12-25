// Image decoding, and what differs from Bun. Bun has no createImageBitmap, so images.ts wrote the pixels
// that Bun reads from the same files. It runs in Hermes only.
const { testFiles: files, Image: HostImage } = globalThis as unknown as {
  testFiles: string;
  Image: new () => HTMLImageElement & { data: Uint8Array };
};
const bytes = async (name: string) =>
  new Uint8Array(await (await fetch(files + "/" + name)).arrayBuffer());
const bitmap = async (name: string, options?: ImageBitmapOptions) =>
  createImageBitmap(await (await fetch(files + "/" + name)).blob(), options);
const imageOf = (name: string) =>
  new Promise<InstanceType<typeof HostImage>>((resolve, reject) => {
    const image = new HostImage();
    image.addEventListener("load", () => resolve(image));
    image.addEventListener("error", reject);
    image.src = files + "/" + name;
  });
let failed = 0;
function check(name: string, ok: boolean, note = ""): void {
  if (!ok) failed++;
  console.log(`${ok ? "ok" : "FAILED"} ${name} ${note}`.trim());
}
const furthest = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length
    ? a.reduce((most, value, i) => Math.max(most, Math.abs(value - b[i]!)), 0)
    : Infinity;

const png = await imageOf("alpha.png");
const pixels = await bytes("alpha.png.rgba");
check("PNG", png.width === 37 && png.height === 21 && furthest(png.data, pixels) === 0);
const jpeg = await imageOf("photo.jpg");
const most = furthest(jpeg.data, await bytes("photo.jpg.rgba"));
check("JPEG", most <= 4, `differs by at most ${most} of 255 from Bun's decoder`);
// blitz-dom/dom-cases.mjs compares the pixels of bitmaps with Chrome.
const small = await bitmap("alpha.png", { resizeWidth: 10 });
check("a smaller bitmap", small.width === 10 && small.height === 6);

const broken = new HostImage();
const failedImage = await new Promise((resolve) => {
  broken.onerror = () => resolve(true);
  broken.src = files + "/text.txt";
});
check("an Image of text fails", failedImage === true);
const webp = await bitmap("photo.webp").catch((error: Error) => error.message);
check("WebP fails without the document's library", String(webp).includes("could not be decoded"));

// Bun's fetch of a file does not look at the signal again.
const controller = new AbortController();
const aborted = fetch(files + "/text.txt", { signal: controller.signal }).catch(
  (error: Error) => error.name,
);
controller.abort();
check("an abort during a fetch", (await aborted) === "AbortError");

// What is not in Hylo on Hermes.
const refusals: [string, () => unknown][] = [
  ["fetch of another scheme", () => fetch("ftp://example.com/")],
  ["new WebSocket", () => new WebSocket("ws://example.com/")],
  ["new Worker", () => new Worker("a.js")],
  ["new Intl.NumberFormat", () => new Intl.NumberFormat("en")],
  ["fetch outside the app", () => fetch("file:///etc/hosts")],
  ["fetch outside the app with escapes", () => fetch(files + "/..%2f..%2fbundle.ts")],
  ["too many random bytes", () => crypto.getRandomValues(new Uint8Array(65537))],
  ["a currency", () => (1).toLocaleString("en-US", { style: "currency", currency: "EUR" })],
];
for (const [name, run] of refusals) {
  let message = "";
  try {
    await run();
  } catch (error) {
    message = (error as Error).message;
  }
  check(name + " is refused", /Hermes|outside|at most|cannot get/.test(message), message);
}
console.log(failed ? `${failed} FAILED` : "all passed");
export {};
