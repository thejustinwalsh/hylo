import base from "./vitest.config.ts";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: base.resolve,
  test: {
    include: [
      "packages/ubrowser/test/core.test.ts",
      "packages/plugin-vite/test/adapter.test.ts",
      "packages/core/test/config*.test.ts",
      "packages/core/test/numeric-emission.test.ts",
    ],
  },
});
