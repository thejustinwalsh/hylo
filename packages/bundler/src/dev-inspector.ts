// Chrome DevTools for an app of `hylo dev --target`. Chrome finds this server by its port, as it
// finds Node's inspector. It passes the messages on, and the engine in the app answers them.
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo, Server } from "node:net";
import type { Duplex } from "node:stream";

/** The port at which chrome://inspect looks. */
const usual = 9229;

/** Splits what a WebSocket client sends into messages of `[opcode, data]`. */
export function frames(take: (opcode: number, data: Buffer) => void) {
  let rest: Buffer = Buffer.alloc(0);
  let parts: Buffer[] = [];
  let kind = 0;
  return (data: Buffer) => {
    rest = rest.length ? Buffer.concat([rest, data]) : data;
    while (rest.length >= 2) {
      const [first, second] = [rest[0]!, rest[1]!];
      let size = second & 127;
      let at = 2;
      if (size === 126) {
        if (rest.length < 4) return;
        [size, at] = [rest.readUInt16BE(2), 4];
      } else if (size === 127) {
        if (rest.length < 10) return;
        [size, at] = [Number(rest.readBigUInt64BE(2)), 10];
      }
      const masked = (second & 128) !== 0;
      const start = at + (masked ? 4 : 0);
      if (rest.length < start + size) return;
      const body = Buffer.from(rest.subarray(start, start + size));
      if (masked) for (let i = 0; i < size; i++) body[i]! ^= rest[at + (i & 3)]!;
      rest = rest.subarray(start + size);
      const opcode = first & 15;
      // A control message can come between the parts of another one.
      if (opcode >= 8) {
        take(opcode, body);
        continue;
      }
      if (opcode) kind = opcode;
      parts.push(body);
      if (!(first & 128)) continue;
      take(kind, Buffer.concat(parts));
      parts = [];
    }
  };
}
export function frame(opcode: number, data: Buffer): Buffer {
  const long = data.length > 0xffff;
  const head = Buffer.alloc(data.length < 126 ? 2 : long ? 10 : 4);
  head[0] = 128 | opcode;
  if (data.length < 126) head[1] = data.length;
  else if (long) {
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(data.length), 2);
  } else {
    head[1] = 126;
    head.writeUInt16BE(data.length, 2);
  }
  return Buffer.concat([head, data]);
}

/** A website can reach a port of this computer too. It must not read or run anything here. */
export function allowed({ headers }: Pick<IncomingMessage, "headers">): boolean {
  if (!/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(headers.host ?? "")) return false;
  return headers.origin === undefined || headers.origin.startsWith("devtools://");
}

type ToApp = (type: "attach" | "detach" | "inspect", text?: string) => void;
export interface Inspector {
  readonly port: number;
  /** The address of a module's source map, which DevTools loads. */
  map(path: string): string;
  /** The app has started. */
  connect(app: ToApp): void;
  disconnect(): void;
  /** Something from the app for DevTools. */
  send(text: string): void;
  close(): void;
}

export async function openInspector(
  title: string,
  mapOf: (path: string) => object | undefined,
): Promise<Inspector> {
  const id = randomUUID();
  let app: ToApp | undefined;
  let client: Duplex | undefined;
  const server = createServer((request, response) => {
    if (!allowed(request)) return void response.writeHead(403).end();
    const { pathname } = new URL(request.url!, "http://127.0.0.1");
    const send = (value: unknown) =>
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (pathname === "/json/version")
      return void send({ Browser: "Hylo/Hermes", "Protocol-Version": "1.3" });
    if (pathname === "/json" || pathname === "/json/list") {
      const address = `127.0.0.1:${port}/${id}`;
      const page = `devtools://devtools/bundled/js_app.html?ws=${address}`;
      const target = {
        id,
        title,
        type: "node",
        description: "The page's JavaScript in the app",
        url: "hylo://" + encodeURIComponent(title),
        webSocketDebuggerUrl: "ws://" + address,
        devtoolsFrontendUrl: page,
      };
      return void send(app ? [target] : []);
    }
    const map = pathname.startsWith(`/${id}/`)
      ? mapOf(decodeURIComponent(pathname.slice(id.length + 2)))
      : undefined;
    if (map) send(map);
    else response.writeHead(404).end();
  });
  server.on("upgrade", (request, socket) => {
    const key = request.headers["sec-websocket-key"];
    if (!allowed(request) || request.url !== `/${id}` || !key || !app)
      return void socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const accept = createHash("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    // A second window takes over.
    client?.destroy();
    client = socket;
    app("attach");
    const read = frames((opcode, data) => {
      if (opcode === 1) app?.("inspect", data.toString());
      else if (opcode === 9) socket.write(frame(10, data));
      else if (opcode === 8) socket.end(frame(8, data));
    });
    socket.on("data", read);
    socket.on("error", () => {});
    socket.on("close", () => {
      if (client !== socket) return;
      client = undefined;
      app?.("detach");
    });
  });
  const port = await listen(server);
  return {
    port,
    map: (path) => `http://127.0.0.1:${port}/${id}/${encodeURIComponent(path)}`,
    connect(next) {
      app = next;
    },
    disconnect() {
      app = undefined;
      client?.destroy();
      client = undefined;
    },
    send(text) {
      if (client?.writable) client.write(frame(1, Buffer.from(text)));
    },
    close() {
      client?.destroy();
      server.close();
      server.closeAllConnections();
    },
  };
}

/** The usual port, or another one when that is taken. */
async function listen(server: Server): Promise<number> {
  for (const port of [usual, 0]) {
    const done = await new Promise<boolean>((next, reject) => {
      const failed = (error: NodeJS.ErrnoException) =>
        port && error.code === "EADDRINUSE" ? next(false) : reject(error);
      server.once("error", failed);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", failed);
        next(true);
      });
    });
    if (done) break;
  }
  return (server.address() as AddressInfo).port;
}
