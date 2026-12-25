import { request } from "node:http";
import { afterEach, expect, test } from "vitest";
import { allowed, frame, frames, openInspector, type Inspector } from "../src/dev-inspector.ts";

let open: Inspector | undefined;
afterEach(() => open?.close());

/** What a browser sends: masked. */
function masked(first: number, text: string): Buffer {
  const mask = Buffer.from([1, 2, 3, 4]);
  const body = Buffer.from(text).map((byte, i) => byte ^ mask[i & 3]!);
  return Buffer.concat([Buffer.from([first, 128 | body.length]), mask, body]);
}

test("reads messages in parts, cut anywhere", () => {
  const got: [number, string][] = [];
  const read = frames((opcode, data) => got.push([opcode, data.toString()]));
  const all = Buffer.concat([masked(1, "ab"), masked(0x89, "ping"), masked(0x80, "cd")]);
  for (const byte of all) read(Buffer.from([byte]));
  expect(got).toEqual([
    [9, "ping"],
    [1, "abcd"],
  ]);
});

test.each([0, 125, 126, 65535, 65536])("writes a message of %i bytes", (size) => {
  const got: Buffer[] = [];
  frames((_, data) => got.push(data))(frame(1, Buffer.alloc(size, 7)));
  expect(got).toEqual([Buffer.alloc(size, 7)]);
});

test("refuses websites", () => {
  const host = "127.0.0.1:9229";
  expect(allowed({ headers: { host } })).toBe(true);
  expect(allowed({ headers: { host, origin: "devtools://devtools" } })).toBe(true);
  expect(allowed({ headers: { host, origin: "https://example.com" } })).toBe(false);
  expect(allowed({ headers: { host: "example.com:9229" } })).toBe(false);
});

test("carries messages between DevTools and the app, and serves source maps", async () => {
  open = await openInspector("game", (path) => (path === "/a.ts" ? { version: 3 } : undefined));
  const list = `http://127.0.0.1:${open.port}/json/list`;
  expect(await (await fetch(list)).json()).toEqual([]);
  const said: string[] = [];
  open.connect((type, text) => {
    said.push(type + (text ?? ""));
    if (type === "inspect") open!.send("answer");
  });
  const [target] = (await (await fetch(list)).json()) as { webSocketDebuggerUrl: string }[];
  const socket = new WebSocket(target!.webSocketDebuggerUrl);
  const answer = new Promise((next) => socket.addEventListener("message", (e) => next(e.data)));
  socket.addEventListener("open", () => socket.send("question"));
  expect(await answer).toBe("answer");
  const ended = new Promise((next) => socket.addEventListener("close", next));
  open.disconnect();
  await ended;
  expect(said).toEqual(["attach", "inspectquestion"]);
  expect(await (await fetch(open.map("/a.ts"))).json()).toEqual({ version: 3 });
  expect((await fetch(open.map("/b.ts"))).status).toBe(404);
  const status = await new Promise((next) =>
    request(list, { headers: { origin: "https://example.com" } }, (r) => next(r.statusCode)).end(),
  );
  expect(status).toBe(403);
});
