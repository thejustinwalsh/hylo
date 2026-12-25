import type { ScriptApi } from "../../../src/script.ts";

export default async function ({ document, settle }: ScriptApi) {
  await settle(300);
  for (const text of ["One", "Two", "Three"]) {
    document.getElementById("status")!.textContent = text;
    await settle(100);
  }
}
