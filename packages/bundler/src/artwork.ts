// Static storefront artwork. Each placement is laid out at its final size.
// https://partner.steamgames.com/doc/store/assets
// https://docs.wavedash.com/publishing/metadata
// https://developer.apple.com/help/app-store-connect/reference/app-information/creative-assets-specifications/
// https://support.google.com/googleplay/android-developer/answer/9866151
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser } from "playwright-core";
import { hostFolder } from "./native-app.ts";

const steam = [
  ["header", 920, 430],
  ["small", 462, 174],
  ["main", 1232, 706],
  ["vertical", 748, 896],
  ["library-capsule", 600, 900],
  ["library-hero", 3840, 1240],
  ["library-logo", 1280, 720],
  ["library-header", 920, 430],
  ["shortcut-icon", 256, 256],
  ["app-icon", 184, 184],
] as const;
const placements = {
  steam,
  wavedash: [["cover", 1920, 1080]],
  ios: [
    ["app-icon", 1024, 1024],
    ["product-page-header", 3840, 1646],
    ["search-results", 3840, 2560],
  ],
  android: [
    ["app-icon", 512, 512],
    ["feature-graphic", 1024, 500],
  ],
} as const;

interface Options {
  root: string;
  target: string;
  template?: string;
  out?: string;
}

function localFile(root: string, path: string) {
  const file = realpathSync(path);
  const name = relative(root, file);
  if (
    isAbsolute(name) ||
    name.split(sep).some((part) => part.startsWith(".")) ||
    !statSync(file).isFile()
  )
    throw new Error(`Artwork files must be inside ${root}: ${path}`);
  return file;
}

export function artworkPlan({ root, target, template, out }: Options) {
  if (!Object.hasOwn(placements, target)) throw new Error("Unknown artwork target " + target);
  const folder = realpathSync(root);
  const output = resolve(root, out ?? join("dist-artwork", target));
  if (out === undefined) {
    for (const path of [join(root, "dist-artwork"), output]) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
        throw new Error("Choose an explicit --out instead of writing through " + path);
    }
  }
  const sizes = placements[target as keyof typeof placements];
  const assets = sizes.map(([asset, width, height]) => {
    const candidates =
      template !== undefined
        ? [resolve(root, template)]
        : [
            join(root, "store-artwork", target, asset + ".html"),
            join(root, "store-artwork", target + ".html"),
            join(root, "store-artwork.html"),
          ];
    const page = candidates.find((path) => existsSync(path) && /\.html?$/i.test(path));
    if (!page)
      throw new Error(`Missing artwork template for ${asset}. Expected ${candidates.join(" or ")}`);
    const html = localFile(folder, page);
    const jpeg = asset === "cover" || (target === "steam" && asset === "app-icon");
    const name = asset + (jpeg ? ".jpg" : ".png");
    const destination = join(output, name);
    const existing = lstatSync(destination, { throwIfNoEntry: false });
    if (existing && !existing.isFile()) throw new Error("Cannot replace " + destination);
    return { asset, width, height, html, jpeg, name, destination };
  });
  return { folder, target, output, assets };
}

type Plan = ReturnType<typeof artworkPlan>;

// Intercept a virtual origin instead of opening a local server or allowing
// file: URLs. Resolve symlinks before serving any file to the template.
const origin = "http://127.0.0.1";
async function draw(browser: Browser, { folder, target }: Plan, item: Plan["assets"][number]) {
  const { asset, html, width, height, jpeg } = item;
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
    javaScriptEnabled: false,
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  const errors = new Set<string>();
  try {
    const path = relative(folder, html).split(sep).map(encodeURIComponent).join("/");
    const address = `${origin}/${path}?target=${target}&asset=${asset}`;
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      try {
        if (
          url.origin !== origin ||
          (request.url() !== address &&
            !["image", "stylesheet", "font"].includes(request.resourceType()))
        )
          throw new Error("Use local images, fonts and CSS only: " + url.href);
        const file = localFile(folder, join(folder, decodeURIComponent(url.pathname)));
        await route.fulfill({ path: file });
      } catch (error) {
        errors.add(String(error));
        await route.abort();
      }
    });
    page.on("console", (message) => {
      if (message.type() === "error" || message.text().includes("Failed to decode downloaded font"))
        errors.add(message.text());
    });
    await page.goto(address);
    await page.evaluate(
      async ({ target, asset }) => {
        Object.assign(document.documentElement.dataset, { target, asset });
        document.body.getBoundingClientRect();
        await document.fonts.ready;
        await Promise.all(Array.from(document.images, (image) => image.decode()));
      },
      { target, asset },
    );
    await page.waitForLoadState("networkidle");
    const logo = asset === "library-logo";
    const playIcon = target === "android" && asset === "app-icon";
    const bytes = await page.screenshot({
      animations: "disabled",
      caret: "hide",
      omitBackground: logo || asset === "shortcut-icon" || playIcon,
      ...(jpeg ? ({ type: "jpeg", quality: 96 } as const) : ({ type: "png" } as const)),
    });
    if (errors.size) throw new Error("Asset failed to load");
    if (logo || playIcon) {
      const { clear, visible, png } = await page.evaluate(async (data) => {
        const image = new Image();
        image.src = "data:image/png;base64," + data;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
        let clear = false,
          visible = false;
        for (let i = 3; i < pixels.length; i += 4) {
          if (pixels[i] === 0) clear = true;
          else visible = true;
        }
        return { clear, visible, png: canvas.toDataURL().split(",")[1]! };
      }, bytes.toString("base64"));
      if (!visible || (logo && !clear))
        throw new Error(
          "Draw a visible icon or logo and keep the library logo background transparent.",
        );
      if (playIcon) {
        // Google Play requires RGBA even when every pixel is opaque.
        const rgba = Buffer.from(png, "base64");
        if (rgba.length > 1024 * 1024) throw new Error("Google Play icons must fit in 1024 KB.");
        return rgba;
      }
    }
    return bytes;
  } catch (error) {
    const reason = errors.size ? [...errors].join("\n") : String(error);
    throw new Error(`Could not render ${asset} from ${html}: ${reason}`, { cause: error });
  } finally {
    await page.close();
  }
}

export async function renderArtwork(options: Options): Promise<string[]> {
  const plan = artworkPlan(options);
  const chrome = pathToFileURL(join(hostFolder, "blitz-dom/chrome.mjs"));
  const { openChrome } = await import(chrome.href);
  const browser: Browser = await openChrome("render storefront artwork");
  try {
    const images = [];
    for (const item of plan.assets) images.push({ item, bytes: await draw(browser, plan, item) });
    // Leave previous exports in place if any template fails. Never clean the
    // output directory, which may also contain hand-authored media.
    mkdirSync(plan.output, { recursive: true });
    const stage = mkdtempSync(join(plan.output, ".artwork-"));
    try {
      for (const { item, bytes } of images) writeFileSync(join(stage, item.name), bytes);
      for (const { item } of images) renameSync(join(stage, item.name), item.destination);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
    return plan.assets.map((item) => item.destination);
  } finally {
    await browser.close();
  }
}
