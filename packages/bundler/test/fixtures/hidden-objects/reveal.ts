import type { ScriptApi } from "../../../src/script.ts";

export default async function ({ step, settle, sleep }: ScriptApi) {
  const game = globalThis as unknown as { __add(): void; __reveal(): void };
  await step("load", () => settle(700));
  await step("add", async () => {
    game.__add();
    await settle(500);
  });
  await step("reveal", async () => {
    game.__reveal();
    await sleep(700);
  });
}
