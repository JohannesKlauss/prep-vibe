import { resolveNoteLink } from "../note-links/note-destination";
import type { BlockPreview, DirectiveSpan, NoteContext } from "../pfm/pfm-tree";

export function blockPreview(directive: DirectiveSpan, context: NoteContext): BlockPreview {
  const { range, value } = directive;

  if (value.kind === "npc-stat-block") return { range, label: value.label };

  if (value.kind !== "note-embed") return directive;

  const target = resolveNoteLink(context, value.embed.destination);

  const note =
    target.kind === "campaign-note"
      ? context.campaign.notes.find(({ path }) => path === target.path)
      : undefined;

  return { range, label: note?.title ?? value.label };
}
