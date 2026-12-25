// WebSocket: the same lines in Chrome, Bun and Hermes. net-server.ts is the server, at `testServer`,
// and the port after it does what no good server does.
const { testServer, testTexts } = globalThis as unknown as {
  testServer: string;
  testTexts?: boolean;
};
const base = testServer.replace(/^http/, "ws");
const raw = base.replace(/:(\d+)$/, (_, port) => ":" + (Number(port) + 1));
const print = (...values: unknown[]) => console.log("WS", ...values);
const note = (...values: unknown[]) => void (testTexts && print("   note", ...values));
const wait = (time: number) => new Promise<void>((resolve) => setTimeout(resolve, time));
const seen = async (key: string) => (await fetch(`${testServer}/seen?key=${key}`)).json();
const cases: [string, () => Promise<unknown> | unknown][] = [];
const test = (name: string, run: () => Promise<unknown> | unknown) => cases.push([name, run]);

const describe = (data: unknown) =>
  typeof data === "string"
    ? data.length > 40
      ? `text of ${data.length}`
      : JSON.stringify(data)
    : data instanceof ArrayBuffer
      ? data.byteLength > 16
        ? `${data.byteLength} bytes`
        : `[${new Uint8Array(data)}]`
      : `${(data as Blob).constructor.name} ${(data as Blob).size}`;
/** All events of a socket until its end, as one line. */
function events(
  url: string,
  steps: (socket: WebSocket, event: Event) => void = () => {},
  protocols?: string | string[],
): Promise<string> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, protocols);
    socket.binaryType = "arraybuffer";
    const lines: string[] = [];
    const hear = (event: Event) => {
      const { type } = event;
      if (type === "message") lines.push(describe((event as MessageEvent).data));
      else if (type === "close") {
        const { code, reason, wasClean } = event as CloseEvent;
        lines.push(`close ${code} "${reason}" ${wasClean}`);
      } else lines.push(type);
      lines[lines.length - 1] += `/${socket.readyState}`;
      steps(socket, event);
      if (type === "close") setTimeout(() => resolve(lines.join(" ")), 30);
    };
    for (const type of ["open", "message", "error", "close"]) socket.addEventListener(type, hear);
  });
}
const throws = (name: string, run: () => unknown) => {
  try {
    run();
    print(name, "=> no error");
  } catch (error) {
    print(name, "=>", (error as Error).name);
    note(String(error));
  }
};
/** Send each, wait for the echoes, and close. */
const echo = (sent: (string | ArrayBuffer | Blob | ArrayBufferView)[]) => {
  let left = sent.length;
  return events(base + "/ws/echo", (socket, { type }) => {
    if (type === "open") for (const each of sent) socket.send(each as string);
    if (type === "message" && !--left) socket.close(1000, "done");
  });
};
const hex = (text: string) => [...new TextEncoder().encode(text)].map((n) => n.toString(16).padStart(2, "0")).join("");
/** What the page sees when the server sends these bytes, and the close that it answers with. */
const faulty = async (name: string, send: string, more = "") => {
  const key = name.replace(/\W/g, "");
  let timer: ReturnType<typeof setTimeout>;
  const line = await events(`${raw}/ws?key=${key}&send=${send}${more}`, (socket, { type }) => {
    // A good frame has no end by itself.
    if (type === "open") timer = setTimeout(() => socket.close(), 300);
  });
  clearTimeout(timer!);
  print(name, "=>", line);
  await wait(50);
  const got = Uint8Array.from((String(await seen(key)).match(/../g) ?? []).map((byte) => parseInt(byte, 16)));
  const frames: string[] = [];
  for (let at = 0; at < got.length; ) {
    const size = got[at + 1]! & 127;
    const data = got.slice(at + 6, at + 6 + size).map((byte, index) => byte ^ got[at + 2 + (index % 4)]!);
    const kind = got[at]! & 15;
    frames.push(kind === 8 && size ? `close ${(data[0]! << 8) | data[1]!}` : `${kind} [${data}]`);
    if (!(got[at + 1]! & 128)) frames.push("no mask");
    at += 6 + size;
  }
  print("   sent back", frames.join(", "));
};

test("the class", () => {
  print(WebSocket.CONNECTING, WebSocket.OPEN, WebSocket.CLOSING, WebSocket.CLOSED, WebSocket.prototype.OPEN);
  const socket = new WebSocket(base + "/ws/echo");
  print(socket.readyState, socket.url.slice(base.length), socket.protocol === "", socket.extensions === "");
  print(socket.bufferedAmount, socket.binaryType, socket instanceof EventTarget, String(socket), socket.onopen);
  socket.binaryType = "other" as BinaryType;
  print(socket.binaryType);
  throws("send too early", () => socket.send("x"));
  throws("code 1001", () => socket.close(1001));
  throws("code 2999", () => socket.close(2999));
  throws("code 5000", () => socket.close(5000));
  throws("a long reason", () => socket.close(1000, "é".repeat(62)));
  socket.close();
  print(socket.readyState);
});
test("wrong addresses", () => {
  for (const url of ["ftp://localhost/", "wss://", "ws://localhost/#a", "ws://a:b/"])
    throws(url, () => new WebSocket(url));
  throws("a protocol twice", () => new WebSocket(base, ["a", "a"]));
  throws("a wrong protocol", () => new WebSocket(base, "a b"));
  throws("an empty protocol", () => new WebSocket(base, ""));
  const socket = new WebSocket(testServer + "/ws/echo?http");
  print(socket.url.replace(/:\d+/, ""));
  socket.close();
});
test("echo", async () => {
  print(await echo(["hello", "", "héllo ✓ 😀", "a\0b", "\ud800x"]));
  const bytes = Uint8Array.of(1, 2, 3, 4, 5);
  print(await echo([bytes.buffer, bytes.subarray(1, 3), new DataView(bytes.buffer, 2), new ArrayBuffer(0)]));
  print(await echo([new Blob(["blob"]), "after", bytes]));
  for (const size of [125, 126, 127, 65535, 65536, 65537, 3_000_000])
    print(size, await echo(["x".repeat(size), new Uint8Array(size)]));
});
test("a blob arrives", async () => {
  const socket = new WebSocket(base + "/ws/echo");
  const data = await new Promise<Blob>((resolve) => {
    socket.onopen = () => socket.send(new Uint8Array([104, 105]));
    socket.onmessage = (event) => resolve(event.data as Blob);
  });
  print(data instanceof Blob, data.size, JSON.stringify(data.type), await data.text());
  socket.close();
});
test("handlers", async () => {
  const order: string[] = [];
  await new Promise<void>((resolve) => {
    const socket = new WebSocket(base + "/ws/echo");
    socket.addEventListener("open", () => order.push("first"));
    socket.onopen = (event) => {
      order.push("second", String(event.target === socket), String(event.bubbles));
      socket.send("x");
    };
    socket.onmessage = (event) => {
      order.push(event.type, event.origin.replace(/:\d+/, ""), event.lastEventId === "" ? "no id" : "id");
      socket.close();
    };
    socket.onclose = (event) => {
      order.push(event.constructor.name);
      resolve();
    };
  });
  print(order.join(" "));
});
test("protocols", async () => {
  let protocol = "";
  const step = (socket: WebSocket, { type }: Event) => {
    if (type === "open") protocol = socket.protocol;
    if (type === "open") socket.close();
  };
  print(await events(base + "/ws/echo?protocol=b", step, ["a", "b"]), protocol);
  print("another", await events(base + "/ws/echo?protocol=c", step, ["a", "b"]));
});
test("the request", async () => {
  await events(base + "/ws/echo?key=head", (socket, { type }) => type === "open" && socket.close(3000, "bye ✓"));
  const head = (await seen("head-head")) as Record<string, string>;
  print(head["sec-websocket-version"], head.cookie, head["user-agent"]!.length > 3, atob(head["sec-websocket-key"]!).length);
  note("origin", head.origin, "extensions", head["sec-websocket-extensions"]);
  await wait(50);
  print("the server saw", JSON.stringify(await seen("head-close")));
});
test("the server closes", async () => {
  print(await events(base + "/ws/close?code=1000&reason=fine"));
  print(await events(base + "/ws/close?code=4321&reason=h%C3%A9"));
  print(await events(base + "/ws/close?code=1011"));
  print(await events(base + "/ws/bye", (socket, { type }) => type === "open" && socket.send("goodbye")));
  print("cut", await events(base + "/ws/cut"));
});
test("no server", async () => {
  print(await events(base.replace(/:\d+$/, ":1/")));
  print("no WebSocket there", await events(base + "/status?code=200"));
  print("404", await events(base + "/nothing"));
  print("a redirect", await events(base + "/redirect?code=302&to=/ws/echo"));
  print("not HTTP", await events(raw + "/nonsense"));
});
test("close before open", async () => {
  const line = await new Promise((resolve) => {
    const socket = new WebSocket(base + "/ws/echo");
    const got: string[] = [];
    for (const type of ["open", "error", "close"])
      socket.addEventListener(type, (event) => {
        got.push(type === "close" ? `close ${(event as CloseEvent).code} ${(event as CloseEvent).wasClean}` : type);
        if (type === "close") resolve(got.join(" "));
      });
    socket.close();
    got.push(String(socket.readyState));
  });
  print(line);
});
test("order", async () => {
  // Every message is a task: promises settle before the next, and none is lost or early.
  let [next, right, settled] = [0, true, 0];
  await events(base + "/ws/many?count=5000", (socket, event) => {
    if (event.type !== "message") return;
    right &&= settled === next && Number((event as MessageEvent).data ?? -1) === next;
    next++;
    void Promise.resolve().then(() => settled++);
    if (next === 5000) socket.close();
  }).catch(() => {});
  print(next, right);
  let timers = 0;
  const timer = setInterval(() => timers++, 1);
  await events(base + "/ws/many?count=20000", (socket, event) => {
    if ((event as MessageEvent).data === "19999") socket.close();
  });
  clearInterval(timer);
  print("timers go on", timers > 3);
});
test("bufferedAmount", async () => {
  let line = "";
  let done = 0;
  await events(base + "/ws/size?key=sizes", (socket, { type }) => {
    if (type === "open") {
      const data = new Uint8Array(8_000_000);
      for (let index = 0; index < 5; index++) socket.send(data);
      socket.send("é");
      line = String(socket.bufferedAmount);
    }
    if (type === "message" && ++done === 6) {
      line += " then " + socket.bufferedAmount;
      socket.close();
      socket.send("late");
      line += ` after close ${socket.bufferedAmount}`;
    }
  });
  print(line);
});
test("large", async () => {
  const start = performance.now();
  print(await events(base + "/ws/large?size=50000000", (socket, { type }) => type === "message" && socket.close()));
  note("50 MB in", Math.round(performance.now() - start), "ms");
});
test("frames", async () => {
  await faulty("a text", "8102" + hex("hi"));
  await faulty("byte by byte", "8102" + hex("hi") + "8203010203", "&bytes=1");
  await faulty("in parts", "0102" + hex("he") + "8901" + hex("p") + "0001" + hex("l") + "8002" + hex("lo"));
  await faulty("a character in two parts", "0101c38001a9");
  await faulty("a ping", "890178");
  await faulty("a pong", "8a0178");
  await faulty("a long length for a short text", "817e0002" + hex("hi"));
  await faulty("with a mask", "818200000000" + hex("hi"));
  await faulty("a reserved bit", "c102" + hex("hi"));
  await faulty("an unknown kind", "8300");
  await faulty("an unknown control kind", "8b00");
  await faulty("a part without a start", "8002" + hex("hi"));
  await faulty("a start within a message", "01016181016a");
  await faulty("a control frame in parts", "090178");
  await faulty("a long control frame", "897e007e" + "00".repeat(126));
  await faulty("a text that is not UTF-8", "8102c328");
  await faulty("a surrogate in UTF-8", "8103eda080");
  await faulty("too large", "827f7fffffffffffffff00");
  await faulty("a close", "880203e8");
  await faulty("a close with a reason", "880503e8" + hex("bye"));
  await faulty("a close without a code", "8800");
  await faulty("a close of one byte", "880103");
  await faulty("a close with 1005", "880203ed");
  await faulty("a close with 999", "880203e7");
  await faulty("a close with a bad reason", "880403e8c328");
  await faulty("a message after a close", "880203e8" + "8102" + hex("hi"));
  await faulty("an end without a close", "8102" + hex("hi"), "&end=1");
});
test("wrong answers", async () => {
  await faulty("accept", "", "&accept=abc");
  await faulty("protocol", "", "&more=Sec-WebSocket-Protocol:%20x%0D%0A");
  await faulty("extension", "", "&more=Sec-WebSocket-Extensions:%20x%0D%0A");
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
