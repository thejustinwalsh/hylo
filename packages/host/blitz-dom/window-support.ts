// Sends SDL events and a virtual gamepad through a hidden window, and checks what
// the page gets. Pass the path of the SDL library that the window library uses.
import { dlopen, ptr } from "bun:ffi";
import { createHost } from "../webgpu/host.ts";
import { Cursors } from "./cursor.ts";
import { DomDocument, type DomEvent } from "./dom.ts";
import { documentPointer } from "./input.ts";

const sdl = dlopen(Bun.argv[2]!, {
  SDL_GetWindows: { args: ["ptr"], returns: "ptr" },
  SDL_GetWindowID: { args: ["u64"], returns: "u32" },
  SDL_GetCursor: { args: [], returns: "ptr" },
  SDL_SetHint: { args: ["ptr", "ptr"], returns: "bool" },
  SDL_PushEvent: { args: ["ptr"], returns: "bool" },
  SDL_AttachVirtualJoystick: { args: ["ptr"], returns: "u32" },
  SDL_DetachVirtualJoystick: { args: ["u32"], returns: "bool" },
  SDL_OpenJoystick: { args: ["u32"], returns: "ptr" },
  SDL_SetJoystickVirtualButton: { args: ["ptr", "i32", "bool"], returns: "bool" },
  SDL_SetJoystickVirtualAxis: { args: ["ptr", "i32", "i16"], returns: "bool" },
}).symbols;

let failed = 0;
function same(name: string, value: unknown, expected: unknown): void {
  const [got, want] = [JSON.stringify(value), JSON.stringify(expected)];
  if (got === want) return;
  failed++;
  console.error(`${name}\n  expected: ${want}\n  got:      ${got}`);
}

const host = createHost({ title: "input", width: 400, height: 300, offscreen: true });
const count = new Int32Array(1);
const { read } = await import("bun:ffi");
const id = sdl.SDL_GetWindowID(read.u64(sdl.SDL_GetWindows(ptr(count))!, 0));

const motion = 0x400;
const down = 0x401;
const up = 0x402;
const wheel = 0x403;
const leave = 0x20d;
/** Queue an event with its fields after the window: [kind, value] pairs. */
function push(type: number, ...fields: ["u32" | "f32", number][]): void {
  const event = new DataView(new ArrayBuffer(128));
  event.setUint32(0, type, true);
  event.setUint32(16, id, true);
  fields.forEach(([kind, value], i) =>
    kind === "f32"
      ? event.setFloat32(24 + i * 4, value, true)
      : event.setUint32(24 + i * 4, value, true),
  );
  sdl.SDL_PushEvent(ptr(event.buffer));
}
const move = (x: number, y: number, dx: number, dy: number, held = 0) =>
  push(motion, ["u32", held], ["f32", x], ["f32", y], ["f32", dx], ["f32", dy]);
const button = (type: number, number: number, x: number, y: number) =>
  push(type, ["u32", number | (type === down ? 0x100 : 0) | 0x10000], ["f32", x], ["f32", y]);

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const document = new DomDocument(
  "<!doctype html><style>body{margin:0}div{width:100px;height:100px}#a{cursor:pointer}#b{cursor:none}</style><div id=a></div><div id=b></div>",
  { pixelWidth: 400, pixelHeight: 300, scale: 1 },
);
const log: string[] = [];
const [a, b] = [document.getElementById("a")!, document.getElementById("b")!];
const types =
  "pointermove pointerdown pointerup pointerleave pointerenter mousemove click auxclick wheel keydown fullscreenchange";
for (const element of [a, b])
  for (const type of types.split(" "))
    element.addEventListener(type, (event) => {
      const { clientX, clientY, movementX, deltaY, buttons } = event as unknown as MouseEvent & WheelEvent;
      const more = type === "wheel" ? deltaY : /move$/.test(type) ? movementX : (buttons ?? "");
      log.push(`${element.id} ${type} ${clientX},${clientY} ${more}`);
    });
document.bubble = (event: DomEvent) => /change$/.test(event.type) && log.push(`document ${event.type}`);
const feed = documentPointer(document, host.optional.input!.pointer!);
const drain = () => {
  host.pump();
  feed.drain(undefined as never);
  document.paint(performance.now());
  return log.splice(0);
};
drain();

move(10, 10, 10, 10);
move(12, 10, 2, 0);
same("moves in one frame", drain(), [
  "a pointerenter 12,10 0",
  "a pointermove 12,10 12",
  "a mousemove 12,10 12",
]);
same("cursor", document.cursor, "pointer");

button(down, 1, 12, 10);
button(up, 1, 12, 10);
same("a click within one frame", drain(), [
  "a pointerdown 12,10 1",
  "a pointerup 12,10 0",
  "a click 12,10 0",
]);

push(wheel, ["f32", 0], ["f32", -1.5], ["u32", 0], ["f32", 12], ["f32", 10]);
const notch = process.platform === "darwin" ? 1 : 100;
same("wheel", drain(), [`a wheel 12,10 ${1.5 * notch}`]);

move(12, 150, 0, 140);
drain();
same("cursor: none", document.cursor, "none");
push(leave);
same("leaving the window", drain(), ["b pointerleave 12,150 0"]);
same("cursor outside", document.cursor, "default");

a.style.cursor = `url("${png}") 3 4, url("http://page.test/other.png"), pointer`;
move(12, 10, 0, -140);
drain();
const [shape, image, other] = document.cursor.split("\n");
same("cursor from an image", [shape, image, other?.split(" ").slice(0, 2)], ["pointer", `3 4 ${png}`, ["0", "0"]]);
const cursors = new Cursors(host.window);
const shown = () => sdl.SDL_GetCursor();
cursors.show("pointer");
const plain = shown();
cursors.show(`pointer\n0 0 ${png}`);
same("cursor while its image loads", shown(), plain);
await Bun.sleep(50);
cursors.show(`pointer\n0 0 ${png}`);
const custom = shown();
same("cursor image shown", custom !== plain && custom !== null, true);
cursors.show("pointer");
same("cursor after an image", shown(), plain);
move(12, 150, 0, 140);
push(leave);
drain();

const asked: string[] = [];
document.shell = {
  setFullscreen: (on) => asked.push(`fullscreen ${on}`),
  lockPointer: (on) => asked.push(`lock ${on}`),
};
move(50, 50, 0, 0);
drain();
const wait = a.requestPointerLock();
same("a lock is told later", log.splice(0), []);
await wait;
same("lock", [log.splice(0), document.pointerLockElement === a], [["document pointerlockchange"], true]);
move(300, 250, 7, 0);
button(down, 1, 300, 250);
button(up, 1, 300, 250);
same("events of a locked pointer", drain(), [
  "a pointermove 50,50 7",
  "a mousemove 50,50 7",
  "a pointerdown 50,50 1",
  "a pointerup 50,50 0",
  "a click 50,50 0",
]);
await b.requestFullscreen();
same("fullscreen", [log.splice(0), document.fullscreenElement === b], [
  ["b fullscreenchange undefined,undefined ", "document fullscreenchange"],
  true,
]);
const none = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
document.keyInput(true, { key: "Escape", code: "Escape", repeat: false, ...none });
await Bun.sleep(1);
same(
  "Escape",
  [document.pointerLockElement, document.fullscreenElement, asked],
  [null, null, ["lock true", "fullscreen true", "lock false", "fullscreen false"]],
);

// SDL_VirtualJoystickDesc: a gamepad with 6 axes and 15 buttons.
// SDL drops the buttons of a gamepad while the window is not in front.
sdl.SDL_SetHint(
  ptr(Buffer.from("SDL_JOYSTICK_ALLOW_BACKGROUND_EVENTS\0")),
  ptr(Buffer.from("1\0")),
);
const pads = host.optional.input!.gamepad!;
const connected: string[] = [];
const sink = {
  connected: (pad: { id: string; index: number }) => connected.push(`+${pad.index} ${pad.id}`),
  disconnected: (pad: { index: number }) => connected.push(`-${pad.index}`),
};
const poll = () => {
  host.pump();
  pads.drain(sink);
  return pads.snapshot();
};
const before = performance.now();
poll();
console.log(`gamepads started in ${(performance.now() - before).toFixed(1)} ms`);
// A gamepad of this computer can have the first place.
const first = poll().findIndex((pad) => !pad);
connected.length = 0;
const name = Buffer.from("Test Pad\0");
const pad = new DataView(new ArrayBuffer(136));
pad.setUint32(0, 136, true);
pad.setUint16(4, 1, true);
pad.setUint16(8, 0x1234, true);
pad.setUint16(10, 0x5678, true);
pad.setUint16(12, 6, true);
pad.setUint16(14, 15, true);
pad.setUint32(28, 0x7fff, true);
pad.setUint32(32, 0x3f, true);
pad.setBigUint64(40, BigInt(ptr(name)), true);
const joystick = sdl.SDL_AttachVirtualJoystick(ptr(pad.buffer));
poll();
same("a new gamepad", connected.splice(0), [
  `+${first} Test Pad (STANDARD GAMEPAD Vendor: 1234 Product: 5678)`,
]);
const stick = sdl.SDL_OpenJoystick(joystick);
sdl.SDL_SetJoystickVirtualButton(stick, 0, true);
sdl.SDL_SetJoystickVirtualButton(stick, 11, true);
sdl.SDL_SetJoystickVirtualAxis(stick, 0, -32768);
sdl.SDL_SetJoystickVirtualAxis(stick, 4, 32767);
sdl.SDL_SetJoystickVirtualAxis(stick, 5, -32768);
poll();
const now = poll()[first]!;
same(
  "buttons and axes",
  [now.buttons.flatMap((state, i) => (state.pressed ? [i] : [])), now.axes[0], now.mapping],
  [[0, 6, 12], -1, "standard"],
);
sdl.SDL_DetachVirtualJoystick(joystick);
same("a gamepad that leaves", [poll()[first], connected], [null, [`-${first}`]]);

// A click on what is in a link follows it, unless the page prevents that.
const followed: string[] = [];
Object.assign(globalThis, { location: new URL("http://page.test/") });
document.follow = (link) => followed.push(link.href);
b.innerHTML = '<a href="https://example.com/a?b"><span>x</span></a>';
const inner = b.querySelector("span")!;
inner.click();
b.addEventListener("click", (event) => event.preventDefault!(), { once: true });
inner.click();
same("a followed link", followed, ["https://example.com/a?b"]);

if (process.platform !== "win32") {
  const file = `${process.env.TMPDIR ?? "/tmp"}/hylo started ${process.pid}`;
  host.window.startProgram("/bin/sh", "-c", 'echo "$1" > "$0"', file, '{"a b":"\u00e9"}');
  for (let i = 0; i < 100 && !(await Bun.file(file).exists()); i++) await Bun.sleep(20);
  await Bun.sleep(20);
  same("a started program", (await Bun.file(file).text()).trim(), '{"a b":"\u00e9"}');
  await Bun.file(file).delete();
}

// One press allows one new window.
document.takeActivation();
same("no press", document.takeActivation(), false);
button(down, 1, 50, 50);
button(up, 1, 50, 50);
drain();
same("a press", [document.takeActivation(), document.takeActivation()], [true, false]);
const finger = (kind: "down" | "up" | "cancel") => {
  const flags = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
  const buttons = kind === "down" ? 1 : 0;
  document.pointerInput(kind, { clientX: 10, clientY: 10, button: 0, buttons, pointerType: "touch", ...flags });
  return document.takeActivation();
};
same("a tap counts at its end", [finger("down"), finger("up")], [false, true]);
same("a finger that scrolls does not count", [finger("down"), finger("cancel")], [false, false]);

document.close();
// The drawable may become available after the player has already released
// a key. Use the real SDL event queue and stand in for a blocking drawable.
const context = host.context;
Object.defineProperty(context, "configured", { value: true, configurable: true });
const keys: boolean[] = [];
const session = {
  canvas: host.canvas,
  update() {
    for (const key of host.window.keys()) if ("down" in key && key.code === "KeyW") keys.push(key.down);
  },
};
try {
  host.pushKey(26, true);
  context.prepareFrame = () => {
    Bun.sleepSync(3);
    host.pushKey(26, false);
    return true;
  };
  host.step(session, performance.now());
  same("keys during acquisition reach the current frame in order", keys, [true, false]);
  host.pump();
  same("no duplicate input on the next frame", [...host.window.keys()], []);
} finally {
  Reflect.deleteProperty(context, "prepareFrame");
  Reflect.deleteProperty(context, "configured");
}
host.close();
console.log(failed ? `${failed} window checks failed` : "The window checks passed");
process.exit(failed ? 1 : 0);
