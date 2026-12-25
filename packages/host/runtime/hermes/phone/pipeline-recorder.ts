// blitz-dom/pipeline-recorder.ts for a phone. The splash page has a device of its own. Metal
// keeps what one device compiled for the next, but a Vulkan driver need not. So on Android
// the recorded pipelines are made on the page's own device, when the page asks for it, and
// the page gets them when it creates the same ones. The splash page still shows the progress.
import type { Recording } from "../../../../bundler/src/recordings.ts";
import { precachePipelines as precache } from "../../../blitz-dom/pipeline-recorder.ts";
import { forWindow, handOut } from "./made-pipelines.ts";

export * from "../../../blitz-dom/pipeline-recorder.ts";

let waiting: { recording: Recording; onDone: () => void } | undefined;

export async function precachePipelines(
  device: GPUDevice,
  recording: Recording,
  onDone: () => void,
): Promise<string[]> {
  if (process.platform !== "android") return precache(device, recording, onDone);
  waiting = { recording, onDone };
  return [];
}

/** Makes what the splash page left. The host calls it with the page's new device. */
export async function preparePipelines(device: GPUDevice, format: string): Promise<void> {
  if (!waiting) return;
  const { recording, onDone } = waiting;
  waiting = undefined;
  await handOut(device, forWindow(recording, format), (own, each) => precache(own, each, onDone));
}
