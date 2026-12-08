import type { Snippet } from "svelte";
import { Result } from "@praha/byethrow";
import type { CampaignWorkspace } from "../../workspace/campaign-workspace";
import { resolveNoteLink, type NoteContext } from "../../authoring/pfm/pfm";
import type { EmbedWorkspace } from "../../authoring/embeds/embed-workspace";

export const readerContext = Symbol();

export type ReaderContext = {
  roomParent?: Snippet;
  workspace: CampaignWorkspace;
  note: NoteContext;
  canToggleTasks: boolean;
  toggleTask: (from: number) => void;
  embeds: EmbedWorkspace;
  embedTrail?: readonly string[];
};

export async function readNpcBlock(context: ReaderContext, destination: string) {
  const target = resolveNoteLink(context.note, destination);
  const unavailable = { kind: "unavailable", message: "NPC note unavailable" } as const;

  if (target.kind !== "campaign-note") {
    return unavailable;
  }

  try {
    const source = await context.workspace.readNote(context.note.campaign.workspace, target.path);

    if (Result.isSuccess(source)) {
      return {
        kind: "available",
        heading:
          context.note.campaign.notes.find((note) => note.path === target.path)?.title ??
          target.path,
        sampleStats: ["Guard · Resolve 3"],
      } as const;
    }
  } catch {
    return unavailable;
  }

  return unavailable;
}
