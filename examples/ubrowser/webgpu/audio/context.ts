// Pays the once-per-process costs of audio while the app loads.
//
// The library's AudioContext constructor is synchronous. Its first call in a
// process costs 100 to 235 ms: about 60 ms builds a table, about 80 ms
// connects to the audio server, and about 20 ms loads the first output unit.
// A game makes its context on the first click, so that time landed in one
// frame. From about 100 ms after prepareAudio the same constructor takes
// about 5 ms. Before that it works as it always did, at the old cost.
//
// The context itself is the library's own, unchanged. An earlier version
// started it on the silent sink and moved it to the device with setSinkId.
// The library cannot move a graph that the page is using: it aborted the
// process about once in 30 runs, and it can stop the main thread for good.
import { dlopen, ptr } from "bun:ffi";
import { join } from "node:path";
import * as native from "node-web-audio-api";
import { libraryDirectory } from "../host-paths.ts";

function openDevice() {
  try {
    return dlopen(join(libraryDirectory, "libhylo_webgpu_window.dylib"), {
      hylo_audio_prepare: { args: [], returns: "void" },
      hylo_audio_output: { args: ["ptr", "ptr"], returns: "i32" },
    }).symbols;
  } catch {
    // An older window library. The first context then pays for the device.
    return undefined;
  }
}
const device = openDevice();
const rate = new Float64Array(1);
const channels = new Uint32Array(1);

let prepared = false;
/** Pay the once-per-process audio costs now. Call while the app loads, not in a frame. */
export function prepareAudio(): void {
  if (prepared) return;
  prepared = true;
  // The audio server and the first output unit, on a background thread.
  device?.hylo_audio_prepare();
  // The first context of a process builds a table for about 60 ms. A context
  // on the silent sink builds the same table and touches no device.
  const Silent = native.AudioContext as unknown as new (options: object) => {
    close(): Promise<void>;
  };
  void new Silent({ sinkId: { type: "none" } }).close().catch(() => {});
}

/** True once the background part of prepareAudio is done. */
export function audioPrepared(): boolean {
  return !!device?.hylo_audio_output(ptr(rate), ptr(channels));
}

/** The library's own AudioContext. */
export const AudioContext = native.AudioContext;
