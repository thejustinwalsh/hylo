import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { EventParser, EventSource } from "../../host/webgpu/event-source.ts";

const ends: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const end of ends.splice(0)) end();
});

/** Serves each request with the next of `answers`, and keeps the headers that it got. */
async function serve(...answers: ((response: ServerResponse) => void)[]) {
  const asked: IncomingHttpHeaders[] = [];
  const server = createServer((request, response) => {
    answers[Math.min(asked.push(request.headers), answers.length) - 1]!(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const source = new EventSource(origin + "/events");
  ends.push(() => {
    source.close();
    server.closeAllConnections();
    server.close();
  });
  return { asked, origin, source };
}
const stream =
  (text: string, end = false) =>
  (response: ServerResponse) => {
    response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    response.write(text);
    if (end) response.end();
  };
const next = (source: EventSource, type: string) =>
  new Promise<MessageEvent>((done) =>
    source.addEventListener(type, (event) => done(event as MessageEvent), { once: true }),
  );

/** What a parser makes of the parts, as [type, data, id]. */
function parse(...parts: string[]) {
  const events: [type: string, data: string, id: string][] = [];
  const waits: number[] = [];
  const parser = new EventParser(
    (type, data) => events.push([type, data, parser.lastEventId]),
    (ms) => waits.push(ms),
  );
  for (const part of parts) parser.read(part);
  return { events, waits, parser };
}

it("reads the fields of an event", () => {
  const { events, waits } = parse(
    ": a comment\n\ndata:one\ndata: two\ndata\nid: 7\n\n",
    "event: score\ndata:  3\nother: x\nretry: 50\nretry: soon\n\n",
    "event: empty\nid: 8\n\ndata: last\n\ndata: not sent\n",
  );
  expect(events).toEqual([
    ["message", "one\ntwo\n", "7"],
    ["score", " 3", "7"],
    ["message", "last", "8"],
  ]);
  expect(waits).toEqual([50]);
});

it("reads lines with any end, at any place where the text is cut", () => {
  const text = "data: a\r\ndata: b\rid: 1\r\n\r\ndata: c\n\n";
  const whole = parse(text).events;
  expect(whole).toEqual([
    ["message", "a\nb", "1"],
    ["message", "c", "1"],
  ]);
  for (let at = 0; at <= text.length; at++)
    expect(parse(text.slice(0, at), text.slice(at)).events).toEqual(whole);
  expect(parse(...text).events).toEqual(whole);
});

it("sends an event whose last line ends with a carriage return without waiting", () => {
  expect(parse("data: a\r\r").events).toEqual([["message", "a", ""]]);
});

it("forgets the id of an event that did not end", () => {
  const { events, parser } = parse("id: 1\ndata: a\n\nid: 2\ndata: b\n");
  parser.reset();
  parser.read("data: c\n\n");
  expect(events).toEqual([
    ["message", "a", "1"],
    ["message", "c", "1"],
  ]);
});

it("gets events from a server", async () => {
  const { asked, origin, source } = await serve(stream("event: score\nid: a\ndata: 3 ✓\n\n"));
  expect(source.readyState).toBe(EventSource.CONNECTING);
  const opened = next(source, "open");
  const score = await next(source, "score");
  await opened;
  expect(score).toMatchObject({ data: "3 ✓", origin, lastEventId: "a" });
  expect(source.readyState).toBe(source.OPEN);
  expect(asked[0]).toMatchObject({ accept: "text/event-stream" });
  expect(asked[0]).not.toHaveProperty("last-event-id");
  source.close();
  expect(source.readyState).toBe(EventSource.CLOSED);
});

it("connects again with the last id when the stream ends", async () => {
  const { asked, source } = await serve(
    stream("retry: 20\nid: 41\ndata: a\n\n", true),
    stream("data: b\n\n"),
  );
  const states: number[] = [];
  source.onerror = () => states.push(source.readyState);
  expect((await next(source, "message")).data).toBe("a");
  expect((await next(source, "message")).data).toBe("b");
  expect(states).toEqual([EventSource.CONNECTING]);
  expect(asked[1]!["last-event-id"]).toBe("41");
});

it.each([
  [undefined, "same-origin"],
  [{ withCredentials: true }, "include"],
] as const)(
  "passes the credential policy to fetch for options %j",
  async (options, credentials) => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () =>
          new Response("data: ready\n\n", { headers: { "content-type": "text/event-stream" } }),
      );
    const url = "https://events.example.com/";
    const source = new EventSource(url, options);
    ends.push(() => source.close());
    expect((await next(source, "message")).data).toBe("ready");
    expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ credentials }));
  },
);

it.each([
  ["another status", (response: ServerResponse) => response.writeHead(503).end()],
  [
    "another type",
    (response: ServerResponse) =>
      response.writeHead(200, { "content-type": "text/plain" }).end("data: a\n\n"),
  ],
])("ends at an answer with %s", async (_, answer) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { asked, source } = await serve(answer);
  await next(source, "error");
  expect(source.readyState).toBe(EventSource.CLOSED);
  expect(log).toHaveBeenCalledOnce();
  expect(asked).toHaveLength(1);
});

it("sends nothing after close", async () => {
  const { source } = await serve(stream("data: a\n\ndata: b\n\n"));
  const got: unknown[] = [];
  source.onmessage = ({ data }: any) => {
    got.push(data);
    source.close();
  };
  source.onerror = () => got.push("error");
  await next(source, "message");
  await new Promise((done) => setTimeout(done, 30));
  expect(got).toEqual(["a"]);
});

it("rejects what is no address", () => {
  expect(() => new EventSource("http://")).toThrow(/is not an address/);
});
