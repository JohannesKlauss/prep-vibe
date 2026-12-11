import type { Directive, SourceRange } from "../pfm/pfm-tree";
import { randomTableStarter } from "../random-tables/random-table-markdown";

export type PlainBlockKind = "wants-and-requests" | "faction-stance" | "clue" | "loot" | "lore";

export type RichBlockKind = "read-aloud" | "stat-sheet" | "info-box";

export type BuiltInBlockKind = PlainBlockKind | RichBlockKind | "random-table";

export type MarkdownBlock =
  | { kind: "starter"; source: string; selection: SourceRange }
  | { kind: "embed"; source: string };

function authoredBlock(
  before: string,
  starter: string,
  after = "",
): Extract<MarkdownBlock, { kind: "starter" }> {
  return {
    kind: "starter",
    source: before + starter + after,
    selection: { fromUtf16: before.length, toUtf16: before.length + starter.length },
  };
}

const sourceByKind = {
  "wants-and-requests": authoredBlock(
    "## Wants and requests\n\n- [ ] ",
    "What do they want?",
    "\n- [ ] What do they ask of the party?",
  ),
  "faction-stance": authoredBlock(
    "## Faction stance\n\n",
    "Describe their opinion of the faction.",
  ),
  clue: authoredBlock("## Clue\n\n", "What can the party discover?"),
  loot: authoredBlock("## Loot\n\n- ", "1 item"),
  lore: authoredBlock("## Lore\n\n", "Write the story behind this."),
  "read-aloud": authoredBlock(
    ":::ReadAloud[Scene]\n\n",
    "Write what the party sees or hears.",
    "\n\n:::",
  ),
  "stat-sheet": authoredBlock(
    ":::StatSheet[Stat sheet]\n\n- *Hits:* ",
    "2",
    "\n- *Combat:* —\n- *Instinct:* —\n- *Armor:* —\n\n:::",
  ),
  "info-box": authoredBlock(":::InfoBox[Details]\n\n- *Location:* ", "Unknown", "\n\n:::"),
  "random-table": authoredBlock(randomTableStarter, ""),
} satisfies Record<BuiltInBlockKind, ReturnType<typeof authoredBlock>>;

export function builtInBlockSource(kind: BuiltInBlockKind) {
  return sourceByKind[kind];
}

export function serializeBuiltInBlock(kind: BuiltInBlockKind): string {
  return builtInBlockSource(kind).source;
}

export function suppressStatTitle(value: Directive, title?: string) {
  return (
    value.kind === "stat-sheet" &&
    (value.label.trim() === title || /^stat sheet$/i.test(value.label.trim()))
  );
}
