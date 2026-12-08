import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, openSync, closeSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

export const repo = "JohannesKlauss/prep-vibe";
export const root = process.cwd();
export const state = resolve(root, ".deliver-pr");

export function command(binary, args, options = {}) {
  const result = spawnSync(binary, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${binary} ${args[0]} failed: ${result.stderr?.trim() || result.status}`,
    );
  }
  return result.stdout?.trim() ?? "";
}

export const git = (...args) => command("git", args);
export const api = (...args) => JSON.parse(command("gh", ["api", ...args]));

export function candidate() {
  const branch = git("branch", "--show-current");
  if (!branch || branch === "main")
    throw new Error("Use a dedicated feature branch.");
  const origin = git("remote", "get-url", "origin");
  if (
    !/^(https:\/\/github\.com\/|git@github\.com:)JohannesKlauss\/prep-vibe(?:\.git)?$/i.test(
      origin,
    )
  ) {
    throw new Error("Origin must be JohannesKlauss/prep-vibe.");
  }
  return { branch, head: git("rev-parse", "HEAD") };
}

export function cleanCandidate(head) {
  const actual = candidate();
  if (actual.head !== head || git("status", "--porcelain")) {
    throw new Error(
      "The candidate commit or worktree changed. Verify the clean candidate again.",
    );
  }
  return actual;
}

export function target() {
  git("fetch", "--quiet", "origin", "main");
  return git("rev-parse", "origin/main");
}

export function checkedCandidate(head, base) {
  const actual = cleanCandidate(head);
  if (target() !== base)
    throw new Error("main moved. Reassess mergeability and repeat validation.");
  return actual;
}

export function checkLog(head, name, args) {
  mkdirSync(state, { recursive: true });
  const path = resolve(state, `${head}-${name}.log`);
  const log = openSync(path, "w");
  try {
    command("pnpm", args, {
      stdio: ["ignore", log, log],
      timeout: 45 * 60_000,
    });
    return { passed: true, path };
  } catch {
    return { passed: false, path };
  } finally {
    closeSync(log);
  }
}

export async function codeScene(tool, args) {
  const child = spawn("cs-mcp", [], {
    cwd: root,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout });
  const messages = lines[Symbol.asyncIterator]();
  child.on("error", () => lines.close());
  child.stdin.on("error", () => lines.close());

  async function send(method, params, id) {
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n",
    );
    if (id === undefined) return;
    for (
      let next = await messages.next();
      !next.done;
      next = await messages.next()
    ) {
      let message;
      try {
        message = JSON.parse(next.value);
      } catch {
        continue;
      }
      if (message.id !== id) continue;
      if (message.error) throw new Error(message.error.message);
      return message.result;
    }
    throw new Error("CodeScene MCP closed before returning a result.");
  }

  const timeout = setTimeout(() => child.kill(), 120_000);
  try {
    await send(
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "prep-vibe-deliver-pr", version: "1" },
      },
      1,
    );
    await send("notifications/initialized", {});
    return await send("tools/call", { name: tool, arguments: args }, 2);
  } finally {
    clearTimeout(timeout);
    lines.close();
    child.kill();
  }
}

export async function validate(head) {
  cleanCandidate(head);
  const base = target();
  const merge = spawnSync("git", ["merge-tree", "--write-tree", base, head], {
    cwd: root,
  });
  if (merge.status !== 0)
    return {
      passed: false,
      head,
      base,
      detail: "Merge with main needs attention.",
    };
  const result = await codeScene("analyze_change_set", {
    git_repository_path: root,
    base_ref: base,
  });
  const report =
    result.content?.map((entry) => entry.text ?? "").join("\n") ?? "";
  const gate = report.match(/"quality_gates"\s*:\s*"([^"]+)"/)?.[1];
  if (result.isError || gate !== "passed")
    return { passed: false, head, base, detail: report };
  for (const [name, args] of [
    ["frontend", ["check:frontend"]],
    ["native", ["check:native:all"]],
  ]) {
    const check = checkLog(head, name, args);
    if (!check.passed) return { passed: false, head, base, detail: check.path };
  }
  checkedCandidate(head, base);
  return {
    passed: true,
    head,
    base,
    detail: "Frontend, native and CodeScene passed.",
  };
}
