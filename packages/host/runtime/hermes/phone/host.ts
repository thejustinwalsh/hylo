// webgpu/host.ts for a phone: touches in place of the mouse's state, and no frames
// while the app is in the background.
import { override, type PointerFeed } from "ubrowser/core";
import { createHost as create } from "../../../webgpu/host.ts";
import type { NativeWindow } from "../../../webgpu/native-window.ts";
import { phone, run } from "./app.ts";
import { preparePipelines } from "./pipeline-recorder.ts";
import { drainTouches } from "./touch.ts";

/** page.ts sets it for an app that goes on after an error, as a page in a browser does. */
export const errors = { ignored: false };
/** The window of the last host, for page.ts. */
export let nativeWindow: NativeWindow | undefined;

export const createHost: typeof create = (options) => {
  const host = create(options);
  nativeWindow = host.window;
  if (errors.ignored) {
    // The first listener for errors is blitz-dom/page.ts's own, which ends the page's loop.
    const { window } = host.platform;
    const listen = window.addEventListener;
    let first = true;
    window.addEventListener = (type, listener, options) => {
      if (type === "error" && first) first = false;
      else listen(type, listener, options);
    };
  }
  const { gpu } = host;
  const requestAdapter = gpu.requestAdapter.bind(gpu);
  gpu.requestAdapter = async (wanted) => {
    const adapter = await requestAdapter(wanted);
    // The splash page is drawn meanwhile.
    if (adapter && !Object.hasOwn(adapter, "hyloPrepares")) {
      Object.defineProperty(adapter, "hyloPrepares", { value: true });
      const requestDevice = adapter.requestDevice.bind(adapter);
      adapter.requestDevice = async (descriptor) => {
        const device = await requestDevice(descriptor);
        await preparePipelines(device as unknown as GPUDevice, gpu.getPreferredCanvasFormat());
        return device;
      };
    }
    return adapter;
  };
  let paused = false;
  // page.ts compares these with the document. Its own part tells the page when the app leaves.
  Object.defineProperties(host.window, {
    state: { get: () => ({ hidden: paused, focused: !paused, fullscreen: false }) },
    // The app already has the whole screen, and there is no pointer to show or to hold.
    setFullscreen: { value() {} },
    setCursor: { value() {} },
    lockPointer: {
      value(on: boolean) {
        if (on) throw new DOMException("A phone has no pointer to lock", "NotSupportedError");
      },
    },
  });
  /** Tell the page when the app has left or is back. */
  const follow = () => {
    const now = phone.hylo_phone_paused() !== 0;
    if (now === paused) return;
    paused = now;
    if (!paused) return run("show");
    run("hide");
    run("save");
    host.context.discardFrame();
    phone.hylo_phone_leave();
  };
  // On Android the call waits in here while the app is in the background.
  const pump = () => {
    const open = host.pump();
    follow();
    return open;
  };
  // A phone can have a mouse too.
  const mouse = host.optional.input!.pointer!;
  const pointer: PointerFeed = {
    drain(emit) {
      mouse.drain(emit);
      drainTouches();
    },
  };
  host.optional.input!.pointer = pointer;
  return override(host, {
    pump: () => pump,
    step: (next) => (session, time, behind) => {
      if (!pump()) return "closed";
      if (paused) return "skipped";
      run("frame");
      return next(session, time, behind);
    },
  });
};
