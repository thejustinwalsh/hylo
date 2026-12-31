// Each request carries its own reply port. A worker can await a cache lookup even while
// its script is starting and ordinary incoming messages are held. Nested workers relay
// the call to their creator, so the page owns every disk transaction.
import {
  cacheApi,
  type CacheCall,
  type CacheReply,
  type Exchange,
} from "../blitz-dom/cache-api.ts";

interface Request {
  call: CacheCall;
  port: MessagePort;
}

export async function serveCache(service: Exchange, { call, port }: Request): Promise<void> {
  if (!(port instanceof MessagePort)) return;
  try {
    const reply = await service(call);
    if (typeof reply === "object") {
      // A file read can return a slice of a pooled buffer. Never send its other bytes.
      const bytes = new Uint8Array(reply.bytes);
      port.postMessage({ reply: { bytes, type: reply.type } }, [bytes.buffer]);
    } else port.postMessage({ reply });
  } catch {
    // Never return file paths or system errors to another thread.
    try {
      port.postMessage({ failed: true });
    } catch {
      /* The worker ended. */
    }
  } finally {
    port.close();
  }
}

export function workerCache(base: string, marker: string) {
  return cacheApi(
    base,
    (call) =>
      new Promise<CacheReply>((resolve, reject) => {
        const { port1, port2 } = new MessageChannel();
        const finish = () => {
          clearTimeout(timer);
          port1.close();
        };
        const fail = () => {
          finish();
          reject(new Error("The page's cache is unavailable"));
        };
        const timer = setTimeout(fail, 10_000);
        port1.onmessageerror = fail;
        port1.onmessage = ({ data }) => {
          if (data.failed) return fail();
          finish();
          resolve(data.reply);
        };
        try {
          const transfer: Transferable[] = [port2];
          if (call.method === "put") transfer.push(call.body.bytes.buffer);
          globalThis.postMessage({ [marker]: { call, port: port2 } }, transfer as never);
        } catch {
          port2.close();
          fail();
        }
      }),
  );
}
