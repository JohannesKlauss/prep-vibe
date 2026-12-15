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
import { editPacket } from "./packet-plan";
import { createPacketReads, openPacket } from "./packet-sources";

it("keeps an unreadable linked note removable and follows readable siblings", async () => {
  const [active, blocked, sibling, leaf] = ["Active", "Blocked", "Sibling", "Leaf"].map((name) =>
    v.parse(notePath, `${name}.md`),
  );

  const campaign: Campaign = {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [active, blocked, sibling, leaf].map((path) => ({
      path,
      title: path,
      properties: { type: "general" },
    })),
    pdfs: [],
    createDirectories: defaultCreateDirectories,
  };

  const readNote = vi.fn<CampaignWorkspace["readNote"]>(async (_workspace, path) => {
    if (path === blocked) {
      return Result.fail({ kind: "note-unavailable", message: "Note is unavailable." });
    }

    return Result.succeed({
      path,
      revision: v.parse(revision, "a".repeat(64)),
      markdownLf: path === sibling ? "[Leaf](Leaf.md)" : "Ready",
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
});
