// webgpu/host.ts for a phone: touches in place of the mouse's state, and no frames
// while the app is in the background.
import { override, type PointerFeed } from "ubrowser/core";
import { createHost as create } from "../../../webgpu/host.ts";
import type { NativeWindow } from "../../../webgpu/native-window.ts";
import { phone, run } from "./app.ts";
import { drainTouches } from "./touch.ts";

/** The window of the last host, for page.ts. */
export let nativeWindow: NativeWindow | undefined;

export const createHost: typeof create = (options) => {
  const host = create(options);
  nativeWindow = host.window;
  let paused = false;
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
