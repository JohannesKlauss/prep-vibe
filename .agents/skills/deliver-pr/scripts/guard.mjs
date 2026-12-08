import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const [state, operation, ...args] = process.argv.slice(2);
const flags = new Map();
for (let index = 0; index < args.length; index += 2) {
  const name = args[index];
  if (
    !name.startsWith("--") ||
    flags.has(name) ||
    args[index + 1] === undefined
  ) {
    throw new Error("Pass each option once as --name value.");
  }
  flags.set(name, args[index + 1]);
}

if (operation === "advance" || operation === "resume") {
  const id = flags.get("--session") ?? "";
  if (!/^[a-f0-9]{32}$/.test(id))
    throw new Error("Use the saved workflow session ID.");
  const file = resolve(state, `skill-kit-${id}.jsonl`);
  const records = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const pending = records.findLast((record) =>
    ["prompt", "error", "done"].includes(record.type),
  );
  if (operation === "resume") {
    console.log(JSON.stringify(pending));
    process.exit(0);
  }
  if (
    !pending ||
    pending.type === "done" ||
    pending.step !== flags.get("--step")
  ) {
    throw new Error("Advance the pending step from this workspace's session.");
  }
  if (flags.size !== 3 || !flags.has("--output"))
    throw new Error("Use --session, --step and --output.");
} else if (operation === "start") {
  if (
    flags.get("--session") !== "new" ||
    flags.get("--output-mode") !== "flag" ||
    [...flags.keys()].some(
      (name) =>
        ![
          "--session",
          "--output-mode",
          "--params",
          "--host",
          "--tools",
        ].includes(name),
    )
  ) {
    throw new Error("Start a local workflow session in flag mode.");
  }
  mkdirSync(state, { recursive: true, mode: 0o700 });
} else if (operation !== "help" || args.length) {
  throw new Error("Use start, advance, resume or help.");
}

const { main } = await import("@contentful/skill-kit/cli");
const { default: workflow } = await import("./workflow.mjs");
process.argv = [
  process.execPath,
  process.argv[1],
  operation,
  ...args,
  "--session-dir",
  state,
];
await main(workflow);
