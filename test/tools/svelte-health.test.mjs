import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "svelte/compiler";
import { scriptView } from "../../tools/check-svelte-health.mjs";

await test("script views preserve positions and isolate module and instance scripts", () => {
  const source =
    '<script module lang="ts">export const thing = 1;</script>\r\n<div>hello</div>\r\n<script lang="ts">\r\n  const value = thing;\r\n</script>\r\n<p>{value}</p>\r\n';

  const component = parse(source, { modern: true });
  const moduleView = scriptView(source, component.module);
  const instanceView = scriptView(source, component.instance);

  assert.equal(moduleView.length, source.length);
  assert.equal(instanceView.length, source.length);
  assert.equal(moduleView.indexOf("export const thing"), source.indexOf("export const thing"));
  assert.equal(instanceView.indexOf("const value"), source.indexOf("const value"));
  assert.equal(moduleView.includes("const value"), false);
  assert.equal(instanceView.includes("export const thing"), false);
  assert.equal(instanceView.split("\r\n").length, source.split("\r\n").length);
  assert.equal(instanceView.includes("<p>"), false);
});

await test("component size counts physical lines without a trailing empty line", async () => {
  const { componentLimits } = await import("../../tools/svelte-component-limits.mjs");
  const valid = "<p>hello</p>\n".repeat(500);
  const excessive = `${valid}<p>extra</p>\n`;

  assert.deepEqual(componentLimits(valid, "Test.svelte"), []);
  assert.match(componentLimits(excessive, "Test.svelte")[0].message, /501 lines/);
  assert.equal(componentLimits(excessive, "Test.svelte")[0].line, 501);
});

await test("state limit counts instance $state and $state.raw calls only", async () => {
  const { componentLimits } = await import("../../tools/svelte-component-limits.mjs");
  const moduleScript = "<script module>const shared = $state(0);</script>\n";

  const declarations = Array.from(
    { length: 7 },
    (_, index) => `let value${index} = $state${index === 0 ? ".raw" : ""}(0);`,
  ).join("\n");

  const script = `${moduleScript}<script>\n${declarations}\nconst snapshot = $state.snapshot(value0);\n// $state(100)\nconst text = "$state(0)";\n`;
  const seven = `${script}</script>`;
  const eight = `${script}let extra = $state(0);\n</script>`;

  assert.deepEqual(componentLimits(seven, "Test.svelte"), []);
  const findings = componentLimits(eight, "Test.svelte");
  assert.equal(findings.length, 1);
  assert.match(findings[0].message, /8 \$state definitions/);
  assert.equal(findings[0].line, eight.slice(0, eight.indexOf("let extra")).split("\n").length);
});
