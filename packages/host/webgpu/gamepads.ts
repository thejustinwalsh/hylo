import type { GamepadFeed, GamepadLike } from "ubrowser/core";
import type { NativeWindow } from "./native-window.ts";

const places = [0, 1, 2, 3];

/** The gamepads of the system, as the web's Gamepad API has them. */
export class Gamepads implements GamepadFeed {
  #window: NativeWindow;
  /** The number of the gamepad in each place, and its name. */
  #known = places.map(() => ({ number: 0, id: "" }));
  #started = false;

  constructor(window: NativeWindow) {
    this.#window = window;
  }

  /** Look for gamepads. That takes time, so it waits until the page asks for them. */
  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#window.startGamepads();
  }

  drain(emit: Parameters<GamepadFeed["drain"]>[0]): void {
    if (!this.#started) return;
    for (const index of places) {
      const known = this.#known[index]!;
      const now = this.#window.gamepad(index);
      if (known.number === (now?.number ?? 0)) continue;
      if (known.number) emit.disconnected(this.#describe(index, undefined));
      known.number = now?.number ?? 0;
      if (!now) continue;
      known.id = this.#window.gamepadName(index);
      emit.connected(this.#describe(index, now.values));
    }
  }

  snapshot(): (GamepadLike | null)[] {
    this.start();
    return places.map((index) => {
      const now = this.#known[index]!.number ? this.#window.gamepad(index) : undefined;
      return now ? this.#describe(index, now.values) : null;
    });
  }

  #describe(index: number, values: Float32Array | undefined): GamepadLike {
    const shake = (strong: number, weak: number, millis: number) =>
      this.#window.shakeGamepad(index, strong, weak, millis);
    const vibrationActuator = {
      type: "dual-rumble",
      effects: ["dual-rumble"],
      async playEffect(
        type: string,
        { duration = 0, startDelay = 0, strongMagnitude = 0, weakMagnitude = 0 } = {},
      ): Promise<string> {
        if (type !== "dual-rumble") throw new TypeError(`Unknown effect ${type}`);
        if (startDelay > 0) await new Promise((resolve) => setTimeout(resolve, startDelay));
        shake(strongMagnitude, weakMagnitude, duration);
        await new Promise((resolve) => setTimeout(resolve, duration));
        return "complete";
      },
      async reset(): Promise<string> {
        shake(0, 0, 0);
        return "complete";
      },
    };
    const gamepad = {
      id: this.#known[index]!.id,
      index,
      connected: values !== undefined,
      mapping: "standard",
      timestamp: performance.now(),
      axes: [...(values?.subarray(17, 21) ?? [0, 0, 0, 0])],
      buttons: Array.from({ length: 17 }, (_, i) => {
        const value = values?.[i] ?? 0;
        // A trigger counts as pressed from the point that Chrome uses.
        return { value, pressed: value > 30 / 255, touched: value > 0 };
      }),
      vibrationActuator,
    };
    return gamepad;
  }
}
