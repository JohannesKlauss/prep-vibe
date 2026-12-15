import { Result } from "@praha/byethrow";
import { projectPfm, projectPfmInContext, type PfmDocument } from "../../authoring/pfm/pfm";
import type { Campaign, CampaignWorkspace, NotePath } from "../../workspace/campaign-workspace";
import { linkedNotePaths } from "../navigation/note-connections";
import { createPacketPlan, type PacketPlan } from "./packet-plan";
import type { PacketReadError, PacketReads, PacketSource } from "./packet-types";

type OpenedPacket = Readonly<{ plan: PacketPlan; unavailable: readonly NotePath[] }>;

function unavailableNote(
  path: NotePath,
  message = "Prep Vibe couldn’t read this note.",
): PacketReadError {
  return { kind: "note-unreadable", path, message };
}

export function createPacketReads(
  workspace: Pick<CampaignWorkspace, "readNote" | "readNoteImage">,
  campaign: Campaign,
  openNotes: ReadonlyMap<NotePath, PfmDocument>,
): PacketReads {
  const notes = new Map(campaign.notes.map((note) => [note.path, note]));
  const captured = new Map(openNotes);
  const cached = new Map<NotePath, Result.ResultAsync<PacketSource, PacketReadError>>();

  async function readSource(path: NotePath): Result.ResultAsync<PacketSource, PacketReadError> {
    const note = notes.get(path);

    if (!note) return Result.fail(unavailableNote(path));

    const context = { campaign, path, title: note.title };
    const live = captured.get(path);

    if (live)
      return Result.succeed({ title: note.title, document: projectPfmInContext(live, context) });

    return Result.pipe(
      workspace.readNote(campaign.workspace, path),
      Result.map(({ markdownLf }) => ({
        title: note.title,
        document: projectPfm(markdownLf, context),
      })),
      Result.mapError((error) =>
        unavailableNote(path, "message" in error ? error.message : undefined),
      ),
    );
  }

  return {
    workspace: campaign.workspace,
    readNote(path) {
      const existing = cached.get(path);

      if (existing) return existing;

      const source = readSource(path).then((result) => {
        if (Result.isFailure(result)) cached.delete(path);

        return result;
      });

      cached.set(path, source);

      return source;
    },
    readImage(image) {
      return workspace.readNoteImage({ workspace: campaign.workspace, image });
    },
  };
}

export function* packetDiscovery(active: NotePath): Generator<NotePath, void, Iterable<NotePath>> {
  const queue = [active];
  const seen = new Set(queue);

  for (const path of queue) {
    const outgoing = yield path;

    for (const target of outgoing) {
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
}

async function readOutgoing(path: NotePath, reads: PacketReads, signal: AbortSignal) {
  if (signal.aborted) return Result.fail({ kind: "cancelled" } as const);
  const result = await reads.readNote(path);

  if (signal.aborted) return Result.fail({ kind: "cancelled" } as const);

  if (Result.isSuccess(result)) {
    return Result.succeed({ outgoing: linkedNotePaths(result.value.document), unavailable: [] });
  }

  if (result.error.kind === "cancelled") return result;

  return Result.succeed({ outgoing: [], unavailable: [path] });
}

export async function openPacket(
  active: NotePath,
  campaign: Campaign,
  reads: PacketReads,
  signal: AbortSignal,
): Result.ResultAsync<OpenedPacket, PacketReadError> {
  const activeNote = campaign.notes.find(({ path }) => path === active);

  if (!activeNote || campaign.workspace !== reads.workspace) {
    return Result.fail(unavailableNote(active));
  }

  const unavailable: NotePath[] = [];
  const paths: NotePath[] = [];
  const visit = packetDiscovery(active);

  for (let next = visit.next(); !next.done;) {
    paths.push(next.value);
    const result = await readOutgoing(next.value, reads, signal);

    if (Result.isFailure(result)) return result;

    unavailable.push(...result.value.unavailable);
    next = visit.next(result.value.outgoing);
  }

  const plan = createPacketPlan(campaign, `${activeNote.title} · GM packet`, paths);

  return Result.succeed({ plan, unavailable });
}
