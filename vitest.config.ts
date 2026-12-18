import { defineConfig } from "vitest/config";

// Separate from vite.config.ts so unit tests don't spin up the Workers runtime.
// The vision tests push a few hundred synthetic frames each (~1 s); a cold or
// busy machine can push one past vitest's 5 s default, so allow more.
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], testTimeout: 30_000 } });
