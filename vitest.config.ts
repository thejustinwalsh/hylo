import { resolve } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@hylo/core": resolve(__dirname, "packages/core/src/index.ts"),
      "@hylo/oracle-strada": resolve(__dirname, "packages/oracle-strada/src/index.ts"),
    },
  },
  test: {
    setupFiles: ["./scripts/vitest-setup.ts"],
    include: ["packages/*/test/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/.stryker-tmp/**", "**/*.bun.test.ts"],
    pool: "forks",
    poolOptions: { forks: { maxForks: 2 } },
  },
});
