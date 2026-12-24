import { afterEach } from "vitest";

// Compiler tests are synchronous. Without a pause, a long file blocks the
// worker until Vitest's reporter times out.
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));
