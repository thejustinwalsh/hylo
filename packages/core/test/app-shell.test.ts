import { describe, expect, it } from "vitest";
import {
  DEFAULT_HYLO_WINDOW_OPTIONS,
  defineHyloConfig,
  resolveHyloProjectConfig,
} from "../src/app-shell.ts";

describe("app-shell config", () => {
  it("provides a single default window when the app declares nothing", () => {
    const config = resolveHyloProjectConfig();

    expect(config.appShell.window).toEqual(DEFAULT_HYLO_WINDOW_OPTIONS);
  });

  it("resolves a configured single window with defaults", () => {
    const config = resolveHyloProjectConfig(
      defineHyloConfig({
        appShell: {
          window: {
            title: "Game",
            frame: { width: 1920, height: 1080 },
            borderless: true,
          },
        },
      }),
    );

    expect(config.appShell.window).toEqual({
      ...DEFAULT_HYLO_WINDOW_OPTIONS,
      title: "Game",
      frame: { x: 0, y: 0, width: 1920, height: 1080 },
      borderless: true,
    });
  });

  it("preserves min and max size overrides together", () => {
    const config = resolveHyloProjectConfig({
      appShell: {
        window: {
          frame: { x: 20, y: 30, width: 800, height: 600 },
          minSize: { width: 640, height: 480 },
          maxSize: { width: 3840, height: 2160 },
        },
      },
    });

    expect(config.appShell.window.minSize).toEqual({ width: 640, height: 480 });
    expect(config.appShell.window.maxSize).toEqual({ width: 3840, height: 2160 });
  });
});
