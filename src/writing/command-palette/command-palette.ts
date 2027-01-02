import { Result } from "@praha/byethrow";

type CommandInfo = {
  id: string;
  label: string;
  keywords?: readonly string[];
};

export type ArgumentProblem = {
  kind: "missing-arguments" | "invalid-arguments";
  message: string;
};

export type Invocation = {
  label?: string;
  run: () => void;
};

export type PaletteCommand = CommandInfo &
  (
    | { kind: "action"; available?(): boolean; run: () => void }
    | {
        kind: "arguments";
        verb: string;
        usage: string;
        prepareBare?(input: string): Invocation | undefined;
        prepare(raw: string): Result.Result<Invocation, ArgumentProblem>;
      }
  );

export type PaletteRow = { id: string; label: string } & (
  | { kind: "ready"; run: () => void }
  | { kind: "needs-input"; usage: string; problem: ArgumentProblem }
);

type ArgumentCommand = Extract<PaletteCommand, { kind: "arguments" }>;

function needsInput(command: ArgumentCommand, problem: ArgumentProblem): PaletteRow {
  const { id, label, usage } = command;

  return { id, label, kind: "needs-input", usage, problem };
}

function readyRow(command: CommandInfo, invocation: Invocation): PaletteRow {
  const { label = command.label, run } = invocation;

  return { id: command.id, label, kind: "ready", run };
}

function prepareRow(command: ArgumentCommand, tail: string): PaletteRow {
  const prepared = command.prepare(tail);

  if (Result.isFailure(prepared)) return needsInput(command, prepared.error);

  return readyRow(command, prepared.value);
}

function prepareBareRow(
  commands: readonly PaletteCommand[],
  input: string,
): PaletteRow | undefined {
  if (!input) return;

  for (const command of commands) {
    if (command.kind !== "arguments") continue;

    const invocation = command.prepareBare?.(input);

    if (invocation) return readyRow(command, invocation);
  }
}

function matches(command: PaletteCommand, query: string): boolean {
  const terms = [command.label, ...(command.keywords ?? [])];

  if (command.kind === "arguments") terms.push(command.verb);

  return terms.some((term) => term.toLowerCase().includes(query));
}

function discoveryRows(command: PaletteCommand): PaletteRow[] {
  const { id, label } = command;

  if (command.kind === "arguments") {
    return [needsInput(command, { kind: "missing-arguments", message: command.usage })];
  }

  if (command.available?.() === false) return [];

  return [{ id, label, kind: "ready", run: command.run }];
}

export function resolveCommands(
  commands: readonly PaletteCommand[],
  query: string,
): readonly PaletteRow[] {
  const input = query.trim();
  const [word] = input.split(/\s/u, 1);
  const verb = word.toLowerCase();

  for (const command of commands) {
    if (command.kind === "arguments" && command.verb.toLowerCase() === verb) {
      return [prepareRow(command, input.slice(word.length).trimStart())];
    }
  }

  const bare = prepareBareRow(commands, input);

  if (bare) return [bare];

  const search = input.toLowerCase();

  return commands.flatMap((command) => (matches(command, search) ? discoveryRows(command) : []));
}
