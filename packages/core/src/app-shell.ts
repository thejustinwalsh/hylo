export interface HyloWindowFrame {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
}

export interface HyloWindowSize {
  readonly width: number;
  readonly height: number;
}

export type HyloResizeEdge =
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right";

export interface HyloMainWindowOptions {
  readonly title?: string;
  readonly frame: HyloWindowFrame;
  readonly minSize?: HyloWindowSize;
  readonly maxSize?: HyloWindowSize;
  readonly displayId?: string;
  readonly visible?: boolean;
  readonly resizable?: boolean;
  readonly borderless?: boolean;
  readonly fullscreen?: boolean;
  readonly vsync?: boolean;
  readonly highDpi?: boolean;
}

export interface HyloResolvedWindowOptions {
  readonly title: string;
  readonly frame: Required<HyloWindowFrame>;
  readonly minSize?: HyloWindowSize;
  readonly maxSize?: HyloWindowSize;
  readonly displayId?: string;
  readonly visible: boolean;
  readonly resizable: boolean;
  readonly borderless: boolean;
  readonly fullscreen: boolean;
  readonly vsync: boolean;
  readonly highDpi: boolean;
}

export interface HyloAppShellConfig {
  readonly window?: Partial<HyloMainWindowOptions>;
}

export interface HyloProjectConfig {
  readonly appShell?: HyloAppShellConfig;
}

export interface HyloResolvedAppShellConfig {
  readonly window: HyloResolvedWindowOptions;
}

export interface HyloResolvedProjectConfig {
  readonly appShell: HyloResolvedAppShellConfig;
}

export const DEFAULT_HYLO_WINDOW_OPTIONS: HyloResolvedWindowOptions = {
  title: "Hylo App",
  frame: { x: 0, y: 0, width: 1280, height: 720 },
  visible: true,
  resizable: true,
  borderless: false,
  fullscreen: false,
  vsync: true,
  highDpi: true,
};

export function defineHyloConfig(config: HyloProjectConfig): HyloProjectConfig {
  return config;
}

export function resolveHyloProjectConfig(
  config: HyloProjectConfig = {},
): HyloResolvedProjectConfig {
  return {
    appShell: {
      window: resolveWindowOptions(config.appShell?.window),
    },
  };
}

function resolveWindowOptions(
  window: Partial<HyloMainWindowOptions> = {},
): HyloResolvedWindowOptions {
  const frameDefaults = window.frame ?? DEFAULT_HYLO_WINDOW_OPTIONS.frame;
  const frame = {
    x: frameDefaults.x ?? DEFAULT_HYLO_WINDOW_OPTIONS.frame.x,
    y: frameDefaults.y ?? DEFAULT_HYLO_WINDOW_OPTIONS.frame.y,
    width: frameDefaults.width ?? DEFAULT_HYLO_WINDOW_OPTIONS.frame.width,
    height: frameDefaults.height ?? DEFAULT_HYLO_WINDOW_OPTIONS.frame.height,
  };
  const resolved: HyloResolvedWindowOptions = {
    title: window.title ?? DEFAULT_HYLO_WINDOW_OPTIONS.title,
    frame,
    visible: window.visible ?? DEFAULT_HYLO_WINDOW_OPTIONS.visible,
    resizable: window.resizable ?? DEFAULT_HYLO_WINDOW_OPTIONS.resizable,
    borderless: window.borderless ?? DEFAULT_HYLO_WINDOW_OPTIONS.borderless,
    fullscreen: window.fullscreen ?? DEFAULT_HYLO_WINDOW_OPTIONS.fullscreen,
    vsync: window.vsync ?? DEFAULT_HYLO_WINDOW_OPTIONS.vsync,
    highDpi: window.highDpi ?? DEFAULT_HYLO_WINDOW_OPTIONS.highDpi,
  };
  if (window.minSize && window.maxSize) {
    return { ...resolved, minSize: window.minSize, maxSize: window.maxSize };
  }
  if (window.minSize) {
    return { ...resolved, minSize: window.minSize };
  }
  if (window.maxSize) {
    return { ...resolved, maxSize: window.maxSize };
  }
  return resolved;
}

export type HyloWindowEventName =
  | "move"
  | "resize"
  | "scalechange"
  | "fullscreenchange"
  | "focus"
  | "blur"
  | "close-requested"
  | "closed";

export interface HyloMainWindow extends EventTarget {
  readonly id: number;
  readonly title: string;
  readonly bounds: Required<HyloWindowFrame>;
  readonly contentSize: HyloWindowSize;
  readonly devicePixelRatio: number;
  readonly fullscreen: boolean;
  readonly borderless: boolean;
  readonly resizable: boolean;
  readonly vsync: boolean;

  setTitle(title: string): void;
  setBounds(bounds: HyloWindowFrame): void;
  setSize(size: HyloWindowSize): void;
  setPosition(x: number, y: number): void;
  setMinSize(size: HyloWindowSize | undefined): void;
  setMaxSize(size: HyloWindowSize | undefined): void;
  setFullscreen(fullscreen: boolean): void;
  setBorderless(borderless: boolean): void;
  setResizable(resizable: boolean): void;
  setVsync(vsync: boolean): void;
  show(): void;
  hide(): void;
  focus(): void;
  close(): void;
  requestUserMove(): void;
  requestUserResize(edge: HyloResizeEdge): void;

  addEventListener(
    type: HyloWindowEventName,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
}
