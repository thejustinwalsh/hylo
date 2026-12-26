// The main program of an app that `hylo build` makes. packages/bundler/src/phone-compile.ts
// writes the entry that calls it with the page.
import { Arena } from "wgpu-bun/src/desc/build.ts";
import {
  packComputePipelineDescriptor,
  packRenderPipelineDescriptor,
} from "wgpu-bun/src/desc/pipeline.ts";
import type { Recording } from "../../../../bundler/src/recordings.ts";
import type { Resume } from "../../../blitz-dom/page.ts";
import { provideWgpuInternals } from "../../../webgpu/wgpu-internals.ts";
import { builtins } from "../../../workers/builtins.ts";
import { installWorkers } from "../../../workers/worker.ts";
import "../../../workers/embind.ts";
import { endApp, native } from "../native.ts";
// bundle.ts swaps the shared modules for the phone's only outside of this folder.
import { cacheFolder, dataFolder } from "./browser-state.ts";
import { unpackDocumentFiles } from "./document-files.ts";
import type { Display } from "./manifest.ts";
import { openPage } from "./page.ts";

export interface AppPage {
  title: string;
  html: string;
  /** Names the folder of the player's data. */
  id: string;
  display: Display;
  /** Keep the page clear of the display's cutouts. */
  safeArea?: boolean;
  splash?: string;
  /** Each runs one of the page's own scripts. */
  scripts: (() => Promise<unknown>)[];
  /** The unit or the bytecode file of a worker's script. */
  worker?(href: string, base: string): string | undefined;
}

/** A file of the app beside the page, or undefined. */
function file(name: string): Uint8Array | undefined {
  const bytes = native.readFile(native.files() + name);
  return bytes && new Uint8Array(bytes);
}

export async function runApp({ scripts, worker, id, ...page }: AppPage): Promise<void> {
  provideWgpuInternals({ Arena, packComputePipelineDescriptor, packRenderPipelineDescriptor });
  unpackDocumentFiles(id);
  const recorded = file("shaders/pipelines.json");
  const baseUrl = "file://" + encodeURI(native.files()) + "web/index.html";
  const { run, splash } = openPage({
    ...page,
    baseUrl,
    storage: dataFolder(id) + "/local-storage.json",
    cache: cacheFolder(id) + "/files",
    precache: recorded && (JSON.parse(new TextDecoder().decode(recorded)) as Recording),
    restart: [],
    ...(native.resume && { resume: JSON.parse(native.resume) as Resume }),
    drawing: (name) => file("web/hylo-canvas/" + name),
  });
  if (worker)
    installWorkers({ href: baseUrl, base: baseUrl, module: (href) => worker(href, baseUrl) });
  Object.assign(globalThis, {
    window: globalThis,
    self: globalThis,
    parent: globalThis,
    top: globalThis,
    frames: globalThis,
  });
  Object.assign(globalThis.window, builtins);
  await splash();
  await run(scripts);
  endApp();
}
