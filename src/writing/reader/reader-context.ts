import { Result } from "@praha/byethrow";
import type { CampaignWorkspace, NotePath } from "../../workspace/campaign-workspace";
import { resolveNoteLink, type NoteContext } from "../../authoring/pfm/pfm";
import type { EmbedWorkspace } from "../../authoring/embeds/embed-workspace";
import type { RandomTable } from "../../authoring/random-tables/random-table";

export const readerContext = Symbol();

export type ReaderContext = {
  workspace: CampaignWorkspace;
  note: NoteContext;
  canToggleTasks: boolean;
  toggleTask: (from: number) => void;
  embeds: EmbedWorkspace;
  embedTrail?: readonly string[];
  randomTableAt?: (fromUtf16: number) => RandomTable | undefined;
};

export async function resolveNpcBlock(
  note: NoteContext,
  destination: string,
  isReadable: (path: NotePath) => Promise<boolean>,
) {
  const target = resolveNoteLink(note, destination);
  const unavailable = { kind: "unavailable", message: "NPC note unavailable" } as const;

  if (target.kind !== "campaign-note") {
    return unavailable;
  }

  try {
    if (await isReadable(target.path)) {
      return {
        kind: "available",
        heading: note.campaign.notes.find(({ path }) => path === target.path)?.title ?? target.path,
        sampleStats: ["Guard · Resolve 3"],
      } as const;
    }
  } catch {
    return unavailable;
  }

  return unavailable;
}

export function readNpcBlock(context: ReaderContext, destination: string) {
  return resolveNpcBlock(context.note, destination, async (path) => {
    const source = await context.workspace.readNote(context.note.campaign.workspace, path);

    return Result.isSuccess(source);
  });
}
