// webgpu/host.ts for a phone: touches in place of the mouse's state, and no frames
// while the app is in the background.
import { override, type PointerFeed } from "ubrowser/core";
import { createHost as create } from "../../../webgpu/host.ts";
import { NativeWindow } from "../../../webgpu/native-window.ts";
import { native } from "../native.ts";
import { phone, run, visibleArea } from "./app.ts";
import { preparePipelines } from "./pipeline-recorder.ts";
import { drainTouches } from "./touch.ts";

/** The window of the last host, for page.ts. */
export let nativeWindow: NativeWindow | undefined;
/** Gives the GPU back when the page ends, and keeps the window for the next one. */
export let endHost = () => {};

export const createHost: typeof create = (options) => {
  const host = create(options);
  nativeWindow = host.window;
  const { gpu } = host;
  const devices = new Set<{ destroy(): void }>();
  const { requestSplashDevice } = host;
  host.requestSplashDevice = async () => {
    const device = await requestSplashDevice();
    devices.add(device);
    return device;
  };
  endHost = () => {
    phone.hylo_phone_end_jobs();
    phone.hylo_phone_keep_window();
    // A page that draws nothing new still holds a frame, and its device must take that back.
    host.context.discardFrame();
    for (const device of devices) device.destroy();
    host.close();
  };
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
  const openUrl = (url: string) => {
    // The page checks this too. An app must not open other apps by their own schemes.
    if (!/^(https?|mailto|tel):/i.test(url)) throw new Error(`The app cannot open ${url}`);
    if (!phone.hylo_phone_open_url(new TextEncoder().encode(url + "\0")))
      console.warn(`No app can open ${url}`);
  };
  let [told, last, since] = ["", "", 0];
  /** Tell the page once when the keyboard covers another part of it. */
  const followKeyboard = () => {
    const visible = (host.metrics.visible = visibleArea());
    const now = JSON.stringify(visible) ?? "";
    // Android moves the page in steps, and a game can make new textures at each event.
    if (now !== last) [last, since] = [now, performance.now()];
    if (now === told || performance.now() - since < 50) return;
    told = now;
    host.platform.window.dispatchEvent(new Event("resize") as never);
  };
  let paused = false;
  const { get: ownState } = Object.getOwnPropertyDescriptor(NativeWindow.prototype, "state")!;
  // page.ts compares these with the document. Its own part tells the page when the app leaves.
  Object.defineProperties(host.window, {
    state: {
      get: () => ({
        hidden: paused,
        focused: !paused,
        fullscreen: false,
        dark: (ownState!.call(host.window) as NativeWindow["state"]).dark,
      }),
    },
    // The page gets a `cancel` event, as when the player closes the dialog.
    chooseFiles: {
      value() {
        console.warn("A phone app cannot choose files yet, so the page gets none");
      },
    },
    chosenFiles: { value: () => [] },
    drops: { value: () => [] },
    // No phone shows it.
    setTitle: { value() {} },
    // The app already has the whole screen, and there is no pointer to show or to hold.
    setFullscreen: { value() {} },
    openUrl: { value: openUrl },
    // The page asks for this when it loads itself again.
    startProgram: {
      value(...command: string[]) {
        native.restart(command.at(-1)!.replace("--hylo-resume=", ""));
      },
    },
    setCursor: { value() {} },
    setImageCursor: { value() {} },
    lockPointer: {
      value(on: boolean) {
        if (on) throw new DOMException("A phone has no pointer to lock", "NotSupportedError");
      },
    },
  });
  /** Tell the page when the app has left or is back. */
  const follow = () => {
    // Older kits only report the pause bit. SDL maps every Android trim
    // level to this hint, including UI hidden. No severity is implied.
    const state = phone.hylo_phone_paused();
    if (state & 2) host.platform.window.dispatchEvent(new Event("memorypressure") as never);
    const now = (state & 1) !== 0;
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
      followKeyboard();
      return next(session, time, behind);
    },
  });
};
