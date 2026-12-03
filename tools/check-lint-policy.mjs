import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function vp(...args) {
  const result = spawnSync("pnpm", ["exec", "vp", ...args], { encoding: "utf8" });

  if (result.error) {
    throw result.error;
  }

  return { status: result.status, output: result.stdout + result.stderr };
}

function check(...args) {
  const result = vp(...args);

  if (result.status !== 0) {
    throw new Error(result.output);
  }
}

const scratch = mkdtempSync("lint-policy-");

try {
  for (const [filename, source] of [
    ["vitest-import.ts", "vitest"],
    ["vite-plus-import.ts", "vite-plus/test"],
  ]) {
    const file = join(scratch, filename);
    writeFileSync(file, `import { vi as vitest } from "${source}";\n\nvitest.mock("./example");\n`);
    const result = vp("lint", file);

    if (result.status !== 1 || !result.output.includes("anti-slop(no-module-mocking)")) {
      throw new Error(`Module mocking was not diagnosed for ${source}.\n${result.output}`);
    }
  }

  const file = join(scratch, "spacing.ts");

  const input = [
    "export function spacing(value: number) {",
    "  const doubled = value * 2;",
    "  return doubled;",
    "}",
    "",
  ].join("\n");

  writeFileSync(file, input);
  const spacing = vp("lint", file);

  if (spacing.status !== 1 || !spacing.output.includes("anti-slop(require-readable-spacing)")) {
    throw new Error(`Spacing was not diagnosed.\n${spacing.output}`);
  }

  check("lint", "--fix", file);
  check("fmt", file);
  const formatted = readFileSync(file, "utf8");
  check("lint", file);
  check("lint", "--fix", file);
  check("fmt", file);

  if (input === formatted || formatted !== readFileSync(file, "utf8")) {
    throw new Error("The spacing fixer and formatter did not converge.");
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log("Verified anti-slop Vitest imports and spacing convergence.");
