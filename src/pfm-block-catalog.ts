import type { Directive } from "./pfm-tree";

export type PlainBlockKind = "wants-and-requests" | "faction-stance" | "clue" | "loot" | "lore";

export type RichBlockKind = "read-aloud" | "stat-sheet" | "info-box";

export type BuiltInBlockKind = PlainBlockKind | RichBlockKind;

const sourceByKind = {
  "wants-and-requests":
    "## Wants and requests\n\n- [ ] What do they want?\n- [ ] What do they ask of the party?",
  "faction-stance": "## Faction stance\n\nDescribe their opinion of the faction.",
  clue: "## Clue\n\nWhat can the party discover?",
  loot: "## Loot\n\n- 1 item",
  lore: "## Lore\n\nWrite the story behind this.",
  "read-aloud": ":::ReadAloud[Scene]\n\nWrite what the party sees or hears.\n\n:::",
  "stat-sheet": ":::StatSheet[Stat sheet]\n\n- *Hits:* 2\n\n:::",
  "info-box": ":::InfoBox[Details]\n\n- *Location:* Unknown\n\n:::",
} satisfies Record<BuiltInBlockKind, string>;

export function serializeBuiltInBlock(kind: BuiltInBlockKind): string {
  return sourceByKind[kind];
}

export function suppressStatTitle(value: Directive, title?: string) {
  return (
    value.kind === "stat-sheet" &&
    (value.label.trim() === title || /^stat sheet$/i.test(value.label.trim()))
  );
}
