import { defineConfig } from "vite-plus";
import { voidPlugin } from "void";

// Unit tests exercise plain functions and do not need the Void app. Loading the Void
// plugin under Vitest starts a second dev server and fails, so skip it there.
const isUnitTest = process.env.VITEST === "true";

export default defineConfig({
  // No Svelte plugin yet: M0 has no pages. Add `voidSvelte()` when the dashboard starts.
  plugins: isUnitTest ? [] : [voidPlugin()],
  // Leave legal text and generated files exactly as they are.
  fmt: {
    ignorePatterns: ["LICENSE.md", "AGENTS.md", "db/migrations/**", "dist/**", "test/golden/**"],
  },
  // `vp check` type-checks .ts files only when both options are on (Vite+ docs).
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
  },
});
