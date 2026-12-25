// fetch over the network: the same lines in Bun and in Hermes. net-server.ts is the server, at
// `testServer`, and the port after it gives broken answers.
const { testServer, testTexts } = globalThis as unknown as {
  testServer: string;
  /** Print the texts of errors and the times too. */
  testTexts?: boolean;
};
const print = (...values: unknown[]) => console.log("NET", ...values);
const note = (...values: unknown[]) => void (testTexts && print("   note", ...values));
const broken = testServer.replace(/:(\d+)$/, (_, port) => ":" + (Number(port) + 1));
const wait = (time: number) => new Promise<void>((resolve) => setTimeout(resolve, time));
interface Seen {
  method: string;
  query: string;
  headers: Record<string, string>;
  size: number;
  hash: number;
  text: string;
}
const json = async <T = Seen>(path: string, init?: RequestInit) =>
  (await (await fetch(testServer + path, init)).json()) as T;
/** What an error is, without its text, which each system writes itself. */
const failure = async (name: string, run: () => Promise<unknown>) => {
  const start = performance.now();
  try {
    print(name, "=> no error", await run());
  } catch (error) {
    print(name, "=>", (error as Error).name, performance.now() - start < 1500 ? "" : "late");
    note(String(error));
  }
};
const parts = (response: Response) => response.body as unknown as AsyncIterable<Uint8Array>;
const cases: [string, () => Promise<unknown>][] = [];
const test = (name: string, run: () => Promise<unknown>) => cases.push([name, run]);

test("get", async () => {
  const response = await fetch(testServer + "/echo?a=1&b=%20#part");
  const { method, query, headers } = (await response.json()) as Seen;
  print(response.status, response.ok, response.redirected, response.url.slice(testServer.length));
  print(response.headers.get("x-answer"), response.headers.get("content-type"), method, query);
  print(headers.accept, headers.cookie, "content-type" in headers, headers["user-agent"]!.length > 3);
});
test("headers", async () => {
  const { headers } = await json("/echo", {
    headers: { Authorization: "Bearer x", "X-Two": "1", "content-type": "a/b", Accept: "text/x" },
  });
  print(headers.authorization, headers["x-two"], headers["content-type"], headers.accept);
});
test("bodies", async () => {
  const large = new Uint8Array(3_000_000).map((_, index) => index * 7);
  const form = new FormData();
  form.set("a", "1");
  form.set("file", new Blob(["text"], { type: "text/x" }), "a.txt");
  const bodies: Record<string, BodyInit> = {
    text: "héllo",
    buffer: large.buffer,
    view: large.subarray(10, 20),
    blob: new Blob(["blob"], { type: "text/x" }),
    params: new URLSearchParams({ a: "b c" }),
    empty: "",
  };
  for (const [name, body] of Object.entries(bodies)) {
    const seen = await json("/echo", { method: "POST", body });
    print(name, seen.method, seen.size, seen.hash, seen.headers["content-type"]);
  }
  const sent = await json("/echo", { method: "POST", body: form });
  print("form", sent.headers["content-type"]!.split(";")[0], sent.text.includes("a.txt"));
});
test("methods", async () => {
  for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const seen = await json("/echo", { method, body: "x" });
    print(seen.method, seen.size);
  }
  const head = await fetch(testServer + "/echo", { method: "HEAD" });
  print("HEAD", head.status, (await head.text()).length);
  print("empty POST", (await json("/echo", { method: "POST" })).headers["content-length"]);
});
test("statuses", async () => {
  for (const code of [200, 201, 204, 304, 400, 401, 404, 500, 503]) {
    const response = await fetch(`${testServer}/status?code=${code}`);
    print(code, response.status, response.ok, response.headers.get("x-kind"), await response.text());
  }
  const post = await fetch(`${testServer}/status?code=401`, { method: "POST", body: "x" });
  print("401 to POST", post.status);
});
test("redirects", async () => {
  const to = encodeURIComponent("/echo?here");
  for (const code of [301, 302, 303, 307, 308]) {
    const response = await fetch(`${testServer}/redirect?code=${code}&to=${to}`, {
      method: "POST",
      body: "sent",
      headers: { "x-own": "1" },
    });
    const seen = (await response.json()) as Seen;
    print(code, response.redirected, response.url.slice(testServer.length), seen.method, seen.text);
    print("  ", seen.headers["content-type"], seen.headers["x-own"]);
  }
  const path = `/redirect?code=302&to=${to}`;
  const manual = await fetch(testServer + path, { redirect: "manual" });
  print("manual", manual.status, manual.headers.get("location"), manual.redirected);
  await failure("error", () => fetch(testServer + path, { redirect: "error" }));
  await failure("loop", () => fetch(testServer + "/loop"));
  print("20", await (await fetch(testServer + "/count?left=19")).text());
});
test("stream", async () => {
  const response = await fetch(testServer + "/slow?parts=5&every=60&type=text/event-stream");
  const start = performance.now();
  const times: number[] = [];
  let text = "";
  for await (const part of parts(response)) {
    times.push(performance.now() - start);
    text += new TextDecoder().decode(part);
  }
  print(text, times.length > 2, times.at(-1)! - times[0]! > 100);
});
test("clone", async () => {
  const response = await fetch(testServer + "/slow?parts=3&every=10");
  const copy = response.clone();
  print((await response.text()) === (await copy.text()), response.bodyUsed);
});
test("abort", async () => {
  await failure("before", () => fetch(testServer + "/echo", { signal: AbortSignal.abort() }));
  const early = new AbortController();
  setTimeout(() => early.abort(), 50);
  await failure("no answer yet", () =>
    fetch(testServer + "/late?after=3000", { signal: early.signal }),
  );
  const during = new AbortController();
  const response = await fetch(testServer + "/slow?parts=100&every=50", { signal: during.signal });
  setTimeout(() => during.abort(new RangeError("mine")), 120);
  await failure("during the body", () => response.text());
  await failure("timeout", () =>
    fetch(testServer + "/late?after=3000", { signal: AbortSignal.timeout(60) }),
  );
  const canceled = await fetch(broken + "/large?mb=2000&key=cancel");
  const reader = canceled.body!.getReader();
  await reader.read();
  await reader.cancel();
  await wait(300);
  const at = await json<number>("/seen?key=cancel");
  await wait(300);
  print("canceled", (await json<number>("/seen?key=cancel")) === at);
  note("sent", at, "MB");
});
test("slow reader", async () => {
  const response = await fetch(broken + "/large?mb=300&key=slow");
  const reader = response.body!.getReader();
  await reader.read();
  await wait(1500);
  const sent = await json<number>("/seen?key=slow");
  note("sent while nobody read:", sent, "MB");
  await reader.cancel();
  let size = 0;
  let sound = true;
  const start = performance.now();
  for await (const part of parts(await fetch(broken + "/large?mb=300&key=whole"))) {
    sound &&= part[0] === (size >> 20) % 256;
    size += part.length;
  }
  note("300 MB in", Math.round(performance.now() - start), "ms");
  print("held back", sent < 64, "whole", size === 300 * 2 ** 20, sound);
});
test("coding", async () => {
  print((await (await fetch(testServer + "/gzip")).text()).length);
  const bytes = await (await fetch(testServer + "/echo?bytes")).arrayBuffer();
  print(bytes instanceof ArrayBuffer, bytes.byteLength > 10);
});
test("no memory of it", async () => {
  print("cookie", await (await fetch(testServer + "/cookie")).text());
  print("again", await (await fetch(testServer + "/cookie")).text());
  const own = await fetch(testServer + "/cookie", { headers: { cookie: "mine=1" } });
  print("own", await own.text(), own.headers.getSetCookie());
  const first = Number(await (await fetch(testServer + "/cached")).text());
  print("cached", Number(await (await fetch(testServer + "/cached")).text()) - first);
});
test("many", async () => {
  const start = performance.now();
  const all = await Promise.all(
    Array.from({ length: 60 }, async (_, index) => (await json("/echo?n=" + index)).query),
  );
  print(all.every((query, index) => query === "?n=" + index));
  note("60 in", Math.round(performance.now() - start), "ms");
});
test("failures", async () => {
  await failure("no server", () => fetch(testServer.replace(/:\d+$/, ":1/")));
  await failure("no name", () => fetch("https://no-such-host.invalid/"));
  await failure("not HTTP", () => fetch(broken + "/nonsense"));
  await failure("cut short", async () => (await fetch(broken + "/short")).text());
  await failure("scheme", () => fetch("ftp://example.com/"));
});

export const done = (async () => {
  for (const [name, run] of cases) {
    print("#", name);
    try {
      await run();
    } catch (error) {
      print(name, "FAILED", String(error));
    }
  }
  print("end");
})();
