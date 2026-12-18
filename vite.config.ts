import { defineConfig } from "vite-plus";
import { voidPlugin } from "void";
import { voidSvelte } from "@void/svelte/plugin";

// Unit tests exercise plain functions and do not need the Void app. Loading the Void
// plugin under Vitest starts a second dev server and fails, so skip it there.
const isUnitTest = process.env.VITEST === "true";

// The layout rules of server/services/README.md.
const noEdges = {
  // The buckets are only typed R2 bindings, and the job consumer needs them.
  group: ["**/edge/*", "!**/edge/buckets.ts", "**/mcp/*", "**/routes/**"],
  message: "Services do not import from server/edge/, server/mcp/ or routes/.",
};
const noIO = {
  group: ["void", "void/**", "cloudflare:workers"],
  message: "server/services/plan/ has no I/O: take data as arguments instead.",
};

export default defineConfig({
  // The only page so far is the landing page (pages/index.svelte), prerendered at build time.
  plugins: isUnitTest ? [] : [voidPlugin(), voidSvelte()],
  // Leave legal text and generated files exactly as they are.
  fmt: {
    ignorePatterns: ["LICENSE.md", "AGENTS.md", "db/migrations/**", "dist/**", "test/golden/**"],
  },
  // `vp check` type-checks .ts files only when both options are on (Vite+ docs).
  lint: {
    // Naming the plugins replaces Oxlint's default list, so the defaults are repeated here.
    plugins: ["typescript", "unicorn", "oxc", "import"],
    rules: {
      // Type-only imports count too: a type cycle still means the files can only be read together.
      "import/no-cycle": ["error", { ignoreTypes: false }],
    },
    // Void's generated `void/db` types import the schema, a cycle we cannot remove.
    overrides: [
      { files: ["db/schema.ts"], rules: { "import/no-cycle": "off" } },
      {
        files: ["server/services/**"],
        rules: { "no-restricted-imports": ["error", { patterns: [noEdges] }] },
      },
      // A later override replaces the rule's options, so plan/ repeats the one above.
      {
        files: ["server/services/plan/**"],
        rules: { "no-restricted-imports": ["error", { patterns: [noEdges, noIO] }] },
      },
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/block-network.ts"],
  },
});
