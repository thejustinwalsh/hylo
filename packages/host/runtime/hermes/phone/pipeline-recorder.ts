// blitz-dom/pipeline-recorder.ts for a phone. The splash page waits only for the recorded
// pipelines of the page's first picture. It has a device of its own: Metal keeps what one device
// compiled for the next, but a Vulkan driver need not. So on Android these are made on the page's
// device, when the page asks for it, and the page gets them when it creates the same ones. The
// others are made there on both systems, while the page runs.
import type { Recording } from "../../../../bundler/src/recordings.ts";
import { precachePipelines as precache } from "../../../blitz-dom/pipeline-recorder.ts";
import { forWindow, handOut, split } from "./made-pipelines.ts";
import { startPipeline } from "./pipeline-jobs.ts";

export * from "../../../blitz-dom/pipeline-recorder.ts";

let waiting: { recording: Recording; onDone: () => void } | undefined;

export async function precachePipelines(
  device: GPUDevice,
  recording: Recording,
  onDone: () => void,
): Promise<string[]> {
  const [first, later] = split(recording);
  const total = Object.keys(recording.pipelines).length;
  const needed = Object.keys(first.pipelines).length;
  let done = 0;
  let shown = 0;
  // The splash page counts all of them, so the first ones fill its bar.
  const progress = () => {
    done++;
    while (shown < (total * done) / needed) (shown++, onDone());
  };
  const android = process.platform === "android";
  waiting = { recording: android ? recording : later, onDone: progress };
  return android ? [] : precache(device, first, progress);
}

/** Makes what the splash page left. The host calls it with the page's new device. */
export async function preparePipelines(device: GPUDevice, format: string): Promise<void> {
  if (!waiting) return;
  const { recording, onDone } = waiting;
  waiting = undefined;
  if (!Object.keys(recording.pipelines).length) return;
  await handOut(
    device,
    forWindow(recording, format),
    (maker, each, later) => precache(maker, each, later ? () => {} : onDone),
    startPipeline,
  );
}
