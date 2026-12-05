import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parse } from "svelte/compiler";
import { componentLimits } from "./svelte-component-limits.mjs";

const root = resolve(import.meta.dirname, "..");

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });

  if (result.error) throw result.error;

  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr}`);

  return result.stdout;
}

// Blank outside the script without shifting any line or column in the component.
export function scriptView(source, script) {
  const blank = (text) => text.replace(/[^\r\n]/g, " ");

  return (
    blank(source.slice(0, script.content.start)) +
    source.slice(script.content.start, script.content.end) +
    blank(source.slice(script.content.end))
  );
}

class CodeScene {
  constructor() {
    this.pending = new Map();
    this.nextId = 0;
    this.process = spawn("cs-mcp", [], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
    this.stderr = "";
    this.process.stderr.setEncoding("utf8");
    this.process.stderr.on("data", (text) => {
      this.stderr += text;
    });
    this.process.stdin.on("error", (error) => this.rejectAll(error));
    this.process.on("error", (error) => this.rejectAll(error));
    this.process.on("exit", (code) =>
      this.rejectAll(new Error(`CodeScene MCP exited (${code}): ${this.stderr}`)),
    );
    createInterface({ input: this.process.stdout }).on("line", (line) => {
      let message;

      try {
        message = JSON.parse(line);
      } catch {
        return;
      }

      const pending = this.pending.get(message.id);

      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);

      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
    });
  }

  rejectAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }

    this.pending.clear();
  }

  request(method, params) {
    const id = ++this.nextId;

    return new Promise((resolveRequest, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CodeScene timed out during ${method}`));
      }, 120_000);

      this.pending.set(id, { resolve: resolveRequest, reject, timer });
      this.process.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async start() {
    await this.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "prep-vibe-svelte-health", version: "1" },
    });
    this.process.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
    );
  }

  async review(file) {
    const result = await this.request("tools/call", {
      name: "code_health_review",
      arguments: { file_path: file },
    });

    const text =
      result.content
        ?.filter((item) => item.type === "text")
        .map((item) => item.text)
        .join("\n") ?? "";

    if (result.isError) throw new Error(`CodeScene review failed: ${text}`);
    const jsonStart = text.indexOf('{"score"');

    if (jsonStart === -1) throw new Error(`Unexpected CodeScene response: ${text}`);
    const review = JSON.parse(text.slice(jsonStart));

    if (!Array.isArray(review.review)) throw new Error(`Invalid CodeScene review: ${text}`);

    return review.review;
  }

  close() {
    this.process.kill();
  }
}

function stagedComponents(files, temp) {
  return files.map((file) => {
    const source = run("git", ["show", `:${file}`]);
    const target = join(temp, "components", file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);

    return { file, source, target };
  });
}

function runRsvelte(staged, temp) {
  const config = join(temp, "rsvelte-config.json");
  // rsvelte reports false positives for parameter names in TypeScript type signatures.
  writeFileSync(config, `${JSON.stringify({ rules: { "no-unused-vars": "off" } })}\n`);

  const result = spawnSync(
    "pnpm",
    [
      "exec",
      "rsvelte",
      "lint",
      "--config",
      config,
      "--deny-warnings",
      "--format",
      "json",
      ...staged.map((item) => item.target),
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );

  const diagnostics = readRsvelteDiagnostics(result);

  for (const diagnostic of diagnostics) printDiagnostic(staged, diagnostic);

  return diagnostics.length;
}

function readRsvelteDiagnostics(result) {
  if (result.error) throw result.error;

  if (result.status !== 0 && result.status !== 1)
    throw new Error(`rsvelte failed: ${result.stderr || result.stdout}`);

  const diagnostics = parseRsvelteOutput(result);

  if (result.status !== 0 && !diagnostics.length)
    throw new Error(`rsvelte exited ${result.status} without diagnostics: ${result.stderr}`);

  return diagnostics;
}

function parseRsvelteOutput(result) {
  let diagnostics;

  try {
    diagnostics = JSON.parse(result.stdout).diagnostics;
  } catch {
    throw new Error(`Could not read rsvelte diagnostics: ${result.stderr}\n${result.stdout}`);
  }

  if (!Array.isArray(diagnostics)) throw new Error("rsvelte did not return diagnostics");

  return diagnostics;
}

function printDiagnostic(staged, diagnostic) {
  const file =
    staged.find((item) => item.target === resolve(root, diagnostic.filename))?.file ??
    diagnostic.filename;

  const line = diagnostic.labels?.[0]?.span?.line;
  const column = diagnostic.labels?.[0]?.span?.column;
  const location = line ? `:${line}${column ? `:${column}` : ""}` : "";
  console.error(
    `${file}${location}: rsvelte ${diagnostic.code ?? "diagnostic"}: ${diagnostic.message}`,
  );
}

function printFinding(file, kind, finding) {
  const functions = finding.functions ?? [];

  if (!functions.length)
    console.error(`${file}: CodeScene ${kind} script view: ${finding.category}`);

  for (const fn of functions) {
    const line = fn["start-line"] ? `:${fn["start-line"]}` : "";
    const details = fn.details ? ` (${fn.details})` : "";
    console.error(
      `${file}${line}: CodeScene ${kind} script view: ${finding.category}: ${fn.title}${details}`,
    );
  }
}

function checkComponentLimits(staged) {
  let count = 0;

  for (const item of staged) {
    for (const finding of componentLimits(item.source, item.file)) {
      console.error(`${item.file}:${finding.line}: component limit: ${finding.message}`);
      count++;
    }
  }

  return count;
}

async function reviewScript(server, temp, item, entry) {
  const { kind, script } = entry;

  if (!script || !item.source.slice(script.content.start, script.content.end).trim()) return 0;

  const extension = /\blang\s*=\s*["']ts["']/.test(
    item.source.slice(script.start, script.content.start),
  )
    ? ".ts"
    : ".js";

  const target = join(temp, "views", item.file, `${kind}${extension}`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, scriptView(item.source, script));
  const findings = await server.review(target);

  for (const finding of findings) printFinding(item.file, kind, finding);

  return findings.length;
}

async function reviewComponents(server, temp, staged) {
  let count = 0;
  await server.start();

  for (const item of staged) {
    const component = parse(item.source, { modern: true, filename: item.file });
    count += await reviewScript(server, temp, item, { kind: "module", script: component.module });
    count += await reviewScript(server, temp, item, {
      kind: "instance",
      script: component.instance,
    });
  }

  return count;
}

async function main() {
  const files = run("git", ["ls-files", "--cached", "-z", "--", "*.svelte"])
    .split("\0")
    .filter(Boolean);

  if (!files.length) {
    console.log("No staged Svelte components to check.");

    return;
  }

  // CodeScene requires review paths inside the current worktree.
  const scratch = join(root, ".scratch");
  mkdirSync(scratch, { recursive: true });
  const temp = mkdtempSync(join(scratch, "svelte-health-"));
  const server = new CodeScene();
  let findings;

  try {
    const staged = stagedComponents(files, temp);
    findings =
      checkComponentLimits(staged) +
      runRsvelte(staged, temp) +
      (await reviewComponents(server, temp, staged));
  } finally {
    server.close();
    rmSync(temp, { recursive: true, force: true });
  }

  if (findings) throw new Error(`Svelte health check failed: ${findings} findings.`);
  console.log(`Svelte health check passed for ${files.length} staged components.`);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
