import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/core/test/config*.test.ts", "packages/core/test/numeric-emission.test.ts"],
  },
});
