import { createServer, type AddressInfo } from "node:net";
import { expect, test } from "vitest";
import { freePort } from "../src/dev.ts";

test("the dev server takes the next port when its own is taken", async () => {
  const other = createServer();
  await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
  const { port } = other.address() as AddressInfo;
  expect(await freePort(port, "127.0.0.1")).toBeGreaterThan(port);
  await new Promise((done) => other.close(done));
  expect(await freePort(port, "127.0.0.1")).toBe(port);
  expect(await freePort(0)).toBe(0);
});
