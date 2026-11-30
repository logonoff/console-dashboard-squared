import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: false,
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["src/testing/setup.ts"],
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "src/**/*.tsx"],
      exclude: [
        "src/**/*.test.ts",
        "src/**/*.test.tsx",
        "src/testing/**",
        "src/lib/ci/__fixtures__/**",
      ],
      reporter: ["text", "html"],
      // The gate. `include` above lists files whether or not a test imports
      // them, so adding an untested module fails the run rather than leaving
      // the percentage untouched.
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
