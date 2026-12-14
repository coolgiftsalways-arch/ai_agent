import { defineConfig } from "vitest/config";

// Separate from vite.config.ts, whose root is the React UI folder.
export default defineConfig({
  test: {
    root: ".",
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Tests must never reach a real Ollama server, Gmail or the user's disk.
    env: { NEXA_CONFIG: "tests/fixtures/nexa.config.test.json" },
  },
});
