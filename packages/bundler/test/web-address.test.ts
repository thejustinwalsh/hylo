import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  inApp,
  onWeb,
  originFor,
  sourceOf,
  useWebAddress,
  webPage,
} from "../../host/workers/web-address.ts";
import { addressScriptGaps } from "../src/address-gaps.ts";
import { webAddressOf } from "../src/hosts.ts";
import { writeNetwork } from "../src/worker-stage.ts";

const base = "file:///Apps/game/index.html";
const files = ["art/a b.png", "level.json", "assets/worker-data.bin"];
const play = "https://play.test/";
const source = (address: string | URL, from = base) => sourceOf(address, from, base);

// Later tests in this process have no address.
afterEach(() => useWebAddress(undefined));

describe("the option", () => {
  test("an address is completed", () => {
    expect(webAddressOf("https://play.test")).toBe(play);
    expect(webAddressOf("https://a.test/game")).toBe("https://a.test/game/");
    expect(webAddressOf("https://a.test/v1.2")).toBe("https://a.test/v1.2/");
    expect(webAddressOf("https://a.test/game/index.html")).toBe("https://a.test/game/index.html");
    expect(webAddressOf("http://localhost:8080")).toBe("http://localhost:8080/");
  });
  test("a phone needs https", () => {
    expect(webAddressOf("https://play.test", true)).toBe(play);
    expect(() => webAddressOf("http://play.test", true)).toThrow("https:");
  });
  test("a wrong address stops the build", () => {
    for (const wrong of ["play.test", "file:///a", "wss://play.test", "https://a:b@play.test", ""])
      expect(() => webAddressOf(wrong)).toThrow("is not the web address");
    for (const wrong of ["https://play.test/?a", "https://play.test/#a"])
      expect(() => webAddressOf(wrong)).toThrow("is not the web address");
  });
});

describe("where a request goes", () => {
  test("a file of the app comes from the app", () => {
    useWebAddress(play, files);
    for (const own of ["level.json", "./level.json", "/level.json", play + "level.json"])
      expect(source(own)).toBe("file:///Apps/game/level.json");
    expect(source(new URL("level.json?v=2#x", play))).toBe("file:///Apps/game/level.json?v=2#x");
    expect(source("art/a b.png")).toBe("file:///Apps/game/art/a%20b.png");
  });
  test("anything else comes from the server", () => {
    useWebAddress(play, files);
    expect(source("/play")).toBe("https://play.test/play");
    expect(source("api/score?a=1")).toBe("https://play.test/api/score?a=1");
    expect(source("https://cdn.test/level.json")).toBe("https://cdn.test/level.json");
    expect(source("//cdn.test/a.png")).toBe("https://cdn.test/a.png");
    expect(source("/%ff")).toBe("https://play.test/%ff");
    expect(source("data:,a")).toBe("data:,a");
    expect(source("file:///etc/passwd")).toBe("file:///etc/passwd");
  });
  test("a game in a folder of a site", () => {
    useWebAddress("https://a.test/games/one/index.html", files);
    expect(source("level.json")).toBe("file:///Apps/game/level.json");
    expect(source("/level.json")).toBe("file:///Apps/game/level.json");
    expect(source("api")).toBe("https://a.test/games/one/api");
    expect(source("/api")).toBe("https://a.test/api");
    expect(source("https://a.test/level.json")).toBe("https://a.test/level.json");
  });
  test("a worker's addresses are relative to its script", () => {
    useWebAddress(play, files);
    const worker = "file:///Apps/game/assets/worker.js";
    expect(source("worker-data.bin", worker)).toBe("file:///Apps/game/assets/worker-data.bin");
    expect(source("api", worker)).toBe("https://play.test/assets/api");
    expect(onWeb(worker, base)).toBe("https://play.test/assets/worker.js");
    expect(inApp("https://play.test/assets/worker.js", base)).toBe(worker);
  });
  test("the page itself", () => {
    useWebAddress("https://a.test/one/play.html", files);
    expect(onWeb(base + "?a#b", base)).toBe("https://a.test/one/play.html?a#b");
    expect(onWeb("https://b.test/", base)).toBe("https://b.test/");
  });
  test("without the option nothing changes", () => {
    expect(webPage()).toBeUndefined();
    expect(source("level.json")).toBe("file:///Apps/game/level.json");
    expect(onWeb(base, base)).toBe(base);
    expect(inApp(play + "a", base)).toBe(play + "a");
    expect(originFor(play)).toBeUndefined();
  });
});

test("requests have the origin that a browser sends", () => {
  useWebAddress("https://a.test/one/", files);
  expect(originFor("wss://a.test/play")).toBe("https://a.test");
  expect(originFor("https://a.test/api")).toBeUndefined();
  expect(originFor("https://a.test/api", "POST")).toBe("https://a.test");
  expect(originFor("https://b.test/api")).toBe("https://a.test");
  expect(originFor("data:,a")).toBeUndefined();
});

test("Bun's fetch and WebSocket send it", async () => {
  const requests: [string, string | null][] = [];
  const sockets: unknown[][] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push([request.url, request.headers.get("origin")]);
    return new Response();
  });
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor(...args: unknown[]) {
        sockets.push(args);
      }
    },
  );
  try {
    const { sendOrigin } = await import("../../host/workers/send-origin.ts");
    useWebAddress(play, files);
    sendOrigin();
    await fetch("https://play.test/api");
    await fetch("https://play.test/api", { method: "post", body: "a" });
    await fetch(new Request("https://b.test/", { headers: { origin: "https://evil.test" } }));
    expect(requests).toEqual([
      ["https://play.test/api", null],
      ["https://play.test/api", "https://play.test"],
      ["https://b.test/", "https://play.test"],
    ]);
    new WebSocket("/play");
    new WebSocket(new URL("/play", play), "a");
    new WebSocket("ws://b.test/");
    vi.stubGlobal("location", new URL("https://play.test/assets/worker.js"));
    new WebSocket("play");
    expect(() => Reflect.construct(WebSocket, [])).toThrow(TypeError);
    const headers = { origin: "https://play.test" };
    expect(sockets).toEqual([
      ["wss://play.test/play", { protocols: [], headers }],
      ["wss://play.test/play", { protocols: "a", headers }],
      ["ws://b.test/", { protocols: [], headers }],
      ["wss://play.test/assets/play", { protocols: [], headers }],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("the module that an app starts with", () => {
  const written = (
    ...options: Parameters<typeof writeNetwork> extends [string, ...infer R] ? R : never
  ) => {
    const folder = mkdtempSync(join(tmpdir(), "hylo-address-"));
    try {
      if (!writeNetwork(folder, ...options)) return undefined;
      const text = readFileSync(join(folder, "network.ts"), "utf8");
      return text.split("\n").filter((line) => line && !line.startsWith("import"));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
  const web = { address: play, files: ["a.png"] };
  test("says the hosts, the address and the files", () => {
    expect(written({ hosts: ["a.test"], web }, "bun")).toEqual([
      "restrictAppFiles();",
      'limitNetwork(["a.test"]);',
      `useWebAddress("${play}", ["a.png"]);`,
      "sendOrigin();",
    ]);
    expect(written({ web }, "hermes")).toEqual([`useWebAddress("${play}", ["a.png"]);`]);
    expect(written({ hosts: [] }, "hermes")).toEqual(["allowHosts([]);"]);
    expect(written({}, "bun")).toEqual(["restrictAppFiles();"]);
    expect(written({}, "hermes")).toBeUndefined();
  });
});

describe("the warning", () => {
  const lines = (code: string) => addressScriptGaps("a.ts", code).map(({ line }) => line);
  test("names a socket at the page's address", () => {
    expect(lines('new WebSocket(new URL("/play", location.href));')).toEqual([1]);
    expect(lines("new window.WebSocket(`wss://${window.location.host}/play`);")).toEqual([1]);
    expect(
      lines(
        'const scheme = location.protocol === "https:" ? "wss" : "ws";\nconst to = `${scheme}://a`;\nnew WebSocket(to);',
      ),
    ).toEqual([3]);
    expect(lines("let url;\nurl = document.location.origin;\nnew WebSocket(url);")).toEqual([3]);
    expect(lines("function url() { return location.host }\nnew WebSocket(url());")).toEqual([2]);
  });
  test("leaves every other socket", () => {
    expect(lines('new WebSocket("wss://a.test/"); console.log(location.href);')).toEqual([]);
    expect(lines("new WebSocket(player.location);")).toEqual([]);
    expect(lines("function go(location: string) { new WebSocket(location); }")).toEqual([]);
    expect(lines("const a = b, b = a; new WebSocket(a); location;")).toEqual([]);
  });
});
