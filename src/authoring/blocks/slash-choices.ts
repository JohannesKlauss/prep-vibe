import type { EmbedAnchorError } from "../embeds/embed-workspace";

export const slashActions = [
  { id: "embed", label: "Embed", detail: "Link a note summary or passage" },
  { id: "wants-and-requests", label: "Wants and requests", detail: "Prompts for an NPC’s motives" },
  { id: "lore", label: "Lore", detail: "Background and history" },
  { id: "clue", label: "Clue", detail: "Something the crew can discover" },
  { id: "loot", label: "Loot", detail: "Items the crew can find" },
  { id: "read-aloud", label: "Read Aloud", detail: "A passage to read to the table" },
  { id: "stat-sheet", label: "Stat sheet", detail: "Editable stats for this note" },
  { id: "random-table", label: "Random table", detail: "Name a table, add outcomes, and roll" },
] as const;

export type LocalBlock = Exclude<(typeof slashActions)[number]["id"], "embed">;

export function anchorFailureMessage(error: EmbedAnchorError) {
  switch (error) {
    case "stale-source":
      return "The source changed. Choose the passage again to retry.";
    case "no-target":
    case "protected-range":
      return "This passage can’t be linked. Choose another block.";
    default:
      return error !== "ambiguous-anchor" && error.kind === "conflict"
        ? error.message
        : "Couldn’t save the source anchor. Try again.";
  }
}
