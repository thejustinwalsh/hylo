// The server for net.ts: bun net-server.ts <port> [certificate key]. It prints "ready".
const [port, cert, key] = process.argv.slice(2);
const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
/** What each path saw, for /seen?key=. */
const seen = new Map<string, unknown>();

interface Peer {
  path: string;
  query: URLSearchParams;
}
const server = Bun.serve<Peer>({
  port: Number(port),
  hostname: "127.0.0.1",
  idleTimeout: 60,
  ...(cert && { tls: { cert: Bun.file(cert), key: Bun.file(key!) } }),
  websocket: {
    maxPayloadLength: 2 ** 28,
    open(socket) {
      const { path, query } = socket.data;
      const number = (name: string) => Number(query.get(name));
      if (path === "/ws/close") socket.close(number("code") || undefined, query.get("reason") ?? "");
      if (path === "/ws/cut") socket.terminate();
      if (path === "/ws/large") socket.send(new Uint8Array(number("size")).fill(7));
      if (path === "/ws/many")
        for (let index = 0; index < number("count"); index++) socket.send(String(index));
      if (path === "/ws/tick")
        void (async () => {
          for (let index = 0; socket.readyState === 1; index++) {
            socket.send(String(index));
            await wait(number("every"));
          }
        })();
    },
    message(socket, message) {
      const { path, query } = socket.data;
      if (path === "/ws/echo") socket.send(message);
      if (path === "/ws/size") socket.send(String(message.length));
      if (path === "/ws/bye") socket.close(4001, "you said " + String(message));
      if (query.has("key")) seen.set(query.get("key")!, (Number(seen.get(query.get("key")!)) || 0) + 1);
    },
    close(socket, code, reason) {
      const key = socket.data.query.get("key");
      if (key) seen.set(key + "-close", [code, reason]);
    },
  },
  async fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/ws/")) {
      const protocol = url.searchParams.get("protocol");
      const headers = protocol ? { "sec-websocket-protocol": protocol } : undefined;
      if (url.searchParams.has("key")) seen.set(url.searchParams.get("key")! + "-head", Object.fromEntries(request.headers));
      const data = { path: url.pathname, query: url.searchParams };
      if (server.upgrade(request, { data, ...(headers && { headers }) })) return undefined;
    }
    const query = (name: string) => url.searchParams.get(name) ?? "";
    const path = url.pathname;
    if (path === "/echo") {
      const headers = Object.fromEntries(request.headers);
      const body = new Uint8Array(await request.arrayBuffer());
      return Response.json(
        {
          method: request.method,
          query: url.search,
          headers,
          size: body.length,
          hash: Bun.hash.crc32(body),
          text: body.length < 1000 ? new TextDecoder().decode(body) : "",
        },
        { headers: { "x-answer": "yes" } },
      );
    }
    if (path === "/status")
      return new Response([204, 304].includes(+query("code")) ? null : "the body", {
        status: +query("code"),
        headers: { "x-kind": "a, b", "cache-control": "max-age=1000" },
      });
    if (path === "/redirect")
      return new Response("moved", {
        status: +query("code"),
        headers: { location: query("to") },
      });
    if (path === "/loop") return Response.redirect(url.href, 302);
    if (path === "/count") {
      const left = +query("left");
      return left ? Response.redirect(`${url.origin}/count?left=${left - 1}`, 302) : new Response("end");
    }
    if (path === "/slow") {
      // A part each `every` milliseconds.
      let left = +query("parts");
      return new Response(
        new ReadableStream({
          async pull(controller) {
            await wait(+query("every"));
            controller.enqueue(new TextEncoder().encode(`part ${left} `));
            if (!--left) controller.close();
          },
        }),
        { headers: query("type") ? { "content-type": query("type") } : {} },
      );
    }
    if (path === "/late") {
      await wait(+query("after"));
      return new Response("late");
    }
    if (path === "/seen") return Response.json(seen.get(query("key")) ?? null);
    if (path === "/gzip")
      return new Response(Bun.gzipSync(new TextEncoder().encode("packed ".repeat(1000))), {
        headers: { "content-encoding": "gzip", "content-type": "text/plain" },
      });
    if (path === "/cookie")
      return new Response(request.headers.get("cookie") ?? "none", {
        headers: { "set-cookie": "a=1; Path=/" },
      });
    if (path === "/cached") {
      const count = Number(seen.get("cached") ?? 0) + 1;
      seen.set("cached", count);
      return new Response(String(count), {
        headers: { "cache-control": "max-age=1000", etag: '"one"' },
      });
    }
    return new Response("no such path", { status: 404 });
  },
});
// Answers that no HTTP server gives: a body that ends early, and no HTTP at all. And /large, whole
// megabytes. Bun's server takes all of it into memory, and this one only what the client takes.
interface Large {
  key: string;
  size: number;
  sent: number;
}
const rawPeers = new Map<unknown, { key: string; closed: boolean }>();
const megabyte = new Uint8Array(2 ** 20);
const more = (socket: Bun.Socket<Large | undefined>) => {
  const { data } = socket;
  while (data && data.sent < data.size) {
    megabyte.fill(data.sent >> 20);
    const written = socket.write(megabyte, data.sent % 2 ** 20);
    if (written <= 0) return;
    data.sent += written;
    seen.set(data.key, data.sent >> 20);
  }
  if (data) socket.end();
};
Bun.listen<Large | undefined>({
  port: Number(port) + 1,
  hostname: "127.0.0.1",
  ...(cert && { tls: { cert: Bun.file(cert), key: Bun.file(key!) } }),
  socket: {
    data(socket, data) {
      const raw = rawPeers.get(socket);
      if (raw) {
        seen.set(raw.key, String(seen.get(raw.key) ?? "") + data.toString("hex"));
        // It answers a close, and ends the connection.
        for (let at = 0; at < data.length; at += 6 + (data[at + 1]! & 127)) {
          if (data[at] !== 0x88) continue;
          const size = data[at + 1]! & 127;
          const mask = data.subarray(at + 2, at + 6);
          const body = data.subarray(at + 6, at + 6 + size).map((byte, index) => byte ^ mask[index % 4]!);
          if (!raw.closed) socket.write(Buffer.concat([Buffer.from([0x88, size]), body]));
          socket.flush();
          socket.end();
        }
        return;
      }
      const url = new URL(data.toString().split(" ")[1] ?? "", "http://a/");
      if (url.pathname === "/ws") {
        // A WebSocket that sends what the query says, in hex, and never answers.
        const query = (name: string) => url.searchParams.get(name);
        const key = /sec-websocket-key: (.*)\r/i.exec(data.toString())![1];
        const accept = new Bun.CryptoHasher("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
        const head = `HTTP/1.1 101 Yes\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${query("accept") ?? accept}\r\n${query("more") ?? ""}\r\n`;
        rawPeers.set(socket, { key: query("key") ?? "raw", closed: /^88/.test(query("send") ?? "") });
        seen.set(query("key") ?? "raw", "");
        const bytes = Buffer.concat([Buffer.from(head), Buffer.from(query("send") ?? "", "hex")]);
        const parts = query("bytes") ? [...bytes].map((byte) => Buffer.from([byte])) : [bytes];
        void (async () => {
          for (const part of parts) {
            socket.write(part);
            socket.flush();
            if (parts.length > 1) await wait(1);
          }
          if (query("end")) socket.end();
        })();
        return;
      }
      if (url.pathname === "/large") {
        const size = Number(url.searchParams.get("mb")) * 2 ** 20;
        socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${size}\r\nConnection: close\r\n\r\n`);
        socket.data = { key: url.searchParams.get("key")!, size, sent: 0 };
        more(socket);
        return;
      }
      if (url.pathname === "/short")
        socket.write("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nonly this");
      else socket.write("this is not HTTP\r\n\r\n");
      socket.flush();
      socket.end();
    },
    drain: more,
  },
});
console.log("ready", server.port);
