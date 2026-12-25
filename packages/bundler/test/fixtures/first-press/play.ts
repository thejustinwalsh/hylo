import type { ScriptApi } from "../../../src/script.ts";

export default async function ({ document, step, until, settle, click }: ScriptApi) {
  const state = () => document.getElementById("load")!.dataset.state;
  await step("load", async () => {
    await click("#load");
    await until(() => state() === "loaded");
    await settle(200);
  });
  await step("start", async () => {
    await click("#load");
    await until(() => state() === "playing");
  });
}
