// The server for net.ts: bun net-server.ts <port> [certificate key]. It prints "ready".
const [port, cert, key] = process.argv.slice(2);
const wait = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
/** What each path saw, for /seen?key=. */
const seen = new Map<string, unknown>();

const server = Bun.serve({
  port: Number(port),
  hostname: "127.0.0.1",
  idleTimeout: 60,
  ...(cert && { tls: { cert: Bun.file(cert), key: Bun.file(key!) } }),
  async fetch(request) {
    const url = new URL(request.url);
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
      const url = new URL(data.toString().split(" ")[1] ?? "", "http://a/");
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
