import { Result } from "@praha/byethrow";
import { expect, it, vi } from "vitest";
import * as v from "valibot";
import { projectPfm } from "../../authoring/pfm/pfm";
import {
  defaultCreateDirectories,
  notePath,
  revision,
  workspaceHandle,
  type Campaign,
  type CampaignWorkspace,
} from "../../workspace/campaign-workspace";
import { editPacket, PacketPlan } from "./packet-plan";
import { createPacketReads, openPacket } from "./packet-sources";

it("follows readable links and adds newly reachable notes on retry without undoing edits", async () => {
  const [active, blocked, sibling, leaf, recovered] = [
    "Active",
    "Blocked",
    "Sibling",
    "Leaf",
    "Recovered",
  ].map((name) => v.parse(notePath, `${name}.md`));

  const campaign: Campaign = {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [active, blocked, sibling, leaf, recovered].map((path) => ({
      path,
      title: path,
      properties: { type: "general" },
    })),
    pdfs: [],
    createDirectories: defaultCreateDirectories,
  };

  let canReadBlocked = false;

  const linkedContent = new Map([
    [sibling, "[Leaf](Leaf.md)"],
    [blocked, "[Recovered](Recovered.md)"],
  ]);

  const readNote = vi.fn<CampaignWorkspace["readNote"]>(async (_workspace, path) => {
    if (path === blocked && !canReadBlocked) {
      return Result.fail({ kind: "note-unavailable", message: "Note is unavailable." });
    }

    return Result.succeed({
      path,
      revision: v.parse(revision, "a".repeat(64)),
      markdownLf: linkedContent.get(path) ?? "Ready",
      lineEndings: [],
    });
  });

  const open = projectPfm("[Blocked](Blocked.md) [Sibling](Sibling.md)", {
    campaign,
    path: active,
  });

  const reads = createPacketReads(
    { readNote, readNoteImage: vi.fn() },
    campaign,
    new Map([[active, open]]),
  );

  const packet = await openPacket(active, campaign, reads, new AbortController().signal);

  expect(packet).toBeSuccess(({ plan, unavailable }) => {
    expect(unavailable).toEqual([blocked]);
    expect(plan.roots.map(({ path }) => path)).toEqual([active, blocked, sibling, leaf]);
    expect(editPacket(plan, { kind: "exclude", path: blocked })).toBeSuccess(({ roots }) => {
      expect(roots.map(({ path }) => path)).toEqual([active, sibling, leaf]);
    });
  });

  await Promise.all([reads.readNote(sibling), reads.readNote(sibling)]);
  expect(readNote.mock.calls.map(([, path]) => path)).toEqual([blocked, sibling, leaf]);

  if (Result.isFailure(packet)) throw new Error("Could not open the packet");

  const edited = Result.pipe(
    editPacket(packet.value.plan, { kind: "exclude", path: sibling }),
    Result.andThen((plan) => editPacket(plan, { kind: "move", path: leaf, before: active })),
    Result.andThen((plan) => editPacket(plan, { kind: "set-title", title: "Reviewed title" })),
  );

  if (Result.isFailure(edited)) throw new Error("Could not edit the packet");

  canReadBlocked = true;
  const retried = await openPacket(active, campaign, reads, new AbortController().signal);
  expect(retried).toBeSuccess(({ plan, unavailable }) => {
    const updated = PacketPlan.addDiscovered(edited.value, plan);
    expect(unavailable).toEqual([]);
    expect(updated.title).toBe("Reviewed title");
    expect(updated.roots.map(({ path }) => path)).toEqual([leaf, active, blocked, recovered]);
  });
});
