import { serializeBuiltInBlock, type BuiltInBlockKind } from "./pfm-block-catalog";

export const slashActions = [
  { id: "embed", label: "Embed", detail: "Link a note summary or passage" },
  { id: "wants-and-requests", label: "Wants and requests", detail: "Prompts for an NPC’s motives" },
  { id: "lore", label: "Lore", detail: "Background and history" },
  { id: "clue", label: "Clue", detail: "Something the crew can discover" },
  { id: "loot", label: "Loot", detail: "Items the crew can find" },
  { id: "read-aloud", label: "Read Aloud", detail: "A passage to read to the table" },
  { id: "stat-sheet", label: "Stat sheet", detail: "Editable stats for this note" },
] as const;

export type LocalBlock = Exclude<(typeof slashActions)[number]["id"], "embed">;

const starterText: Record<LocalBlock, string> = {
  "wants-and-requests": "What do they want?",
  lore: "Write the story behind this.",
  clue: "What can the party discover?",
  loot: "1 item",
  "read-aloud": "Write what the party sees or hears.",
  "stat-sheet": "2",
};

export function localBlockSource(kind: LocalBlock) {
  const source =
    kind === "stat-sheet"
      ? ":::StatSheet[Stat sheet]\n\n- *Hits:* 2\n- *Combat:* —\n- *Instinct:* —\n- *Armor:* —\n\n:::"
      : serializeBuiltInBlock(kind satisfies BuiltInBlockKind);

  const placeholder = starterText[kind];
  const from = source.indexOf(placeholder);

  return { source, from, to: from + placeholder.length };
}
