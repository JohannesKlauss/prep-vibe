import byethrow from "@praha/byethrow-oxlint";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import byenull from "byenull-oxlint";
import { defineConfig } from "vite-plus";
import { pdfAssets } from "./src/writing/pdf-viewer/pdf-assets";

const ignores = [
  ".agents/**",
  ".codex/**",
  ".idea/**",
  ".scratch/**",
  "docs/design",
  "tools/oxlint/anti-slop/**",
  "src-tauri/target/**",
  "src-tauri/gen/**",
];

export default defineConfig({
  plugins: [svelte(), pdfAssets()],
  clearScreen: false,
  server: { host: "localhost", port: 1420, strictPort: true },
  fmt: { svelte: true, ignorePatterns: [...ignores, "DESIGN.md", "test/fixtures/**"] },
  lint: {
    extends: [byethrow.recommended, byenull.recommended],
    ignorePatterns: ignores,
    jsPlugins: [{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" }],
    options: { typeAware: true, typeCheck: true },
    overrides: [
      {
        files: [
          "**/src/campaign/creation/note-creation.ts",
          "**/src/campaign/deletion/note-deletion.ts",
          "**/src/authoring/pfm/pfm-unlink-label.ts",
          "**/src/drafts/draft-batch.ts",
          "**/src/drafts/conflict-review.ts",
          "**/src/writing/note-tabs/tab-transitions.ts",
          "**/src/workspace/workspace-protocol.ts",
        ],
        rules: {
          "no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  regex: "^(svelte($|/)|@tauri-apps/)",
                  allowTypeImports: true,
                  message:
                    "Keep domain decisions pure. Use the runtime dependency in the workflow or adapter.",
                },
              ],
            },
          ],
        },
      },
    ],
    rules: {
      "oxc/no-accumulating-spread": "error",
      "anti-slop/no-array-filter-map": "error",
      "anti-slop/no-reduce-accumulator-copy": "error",
      "anti-slop/no-chained-type-assertions": "error",
      "anti-slop/no-conditional-empty-object-spread": "error",
      "anti-slop/no-known-value-widening": "error",
      "anti-slop/no-module-mocking": "error",
      "anti-slop/no-object-parameters": "error",
      "anti-slop/no-reflect-apply": "error",
      "anti-slop/no-reflect-get": "error",
      "anti-slop/no-runtime-typeof": "error",
      "anti-slop/no-shape-in-symbol-names": "error",
      "anti-slop/no-unknown-parameters": "error",
      "anti-slop/no-unknown-returns": "error",
      "anti-slop/no-unknown-type-aliases": "error",
      "anti-slop/no-unsafe-dictionary-type": "error",
      "anti-slop/no-widen-then-assert": "error",
      "anti-slop/require-readable-spacing": "error",
      "anti-slop/require-safety-comment-for-type-assertion": "error",
    },
  },
});
