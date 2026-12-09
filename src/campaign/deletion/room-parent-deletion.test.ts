import { Result } from "@praha/byethrow";
import { expect, test, vi } from "vite-plus/test";
import { prepareDeletion, type DeletionHost } from "./delete-note";
import { deletionFixture } from "./deletion-fixture";

test.each([
  { note: "Room", roomMarker: "\uFEFF", locationMarker: "", hasBom: false, blocked: true },
  { note: "Location", roomMarker: "", locationMarker: "\uFEFF", hasBom: false, blocked: true },
  {
    note: "both notes",
    roomMarker: "\uFEFF",
    locationMarker: "\uFEFF",
    hasBom: false,
    blocked: true,
  },
  {
    note: "BOM-prefixed source",
    roomMarker: "\uFEFF",
    locationMarker: "",
    hasBom: true,
    blocked: false,
  },
  { note: "ordinary Room", roomMarker: "", locationMarker: "", hasBom: false, blocked: true },
  {
    note: "Room with a joined ending",
    roomMarker: "",
    locationMarker: "",
    hasBom: false,
    blocked: true,
    roomType: ">-\n\n  room",
    roomEndings: ["lf", "cr", "lf", "lf", "lf"] as const,
  },
])("checks room-parent refs when reopening the $note", async (scenario) => {
  const { roomMarker, locationMarker, hasBom, blocked, roomType = "room", roomEndings } = scenario;

  const { campaign, sources, target } = deletionFixture({
    "Gate.md": `${locationMarker}---\ntype: location\n---`,
    "Rooms/Watch.md": `${roomMarker}---\ntype: ${roomType}\nparent: ../Gate.md # keep the authored key\n---`,
  });

  const watch = sources[1].path;
  const openDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["openDraft"]>();
  const saveDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["saveDraft"]>();
  const deleteNote = vi.fn<ReturnType<DeletionHost["workspace"]>["deleteNote"]>();

  const host: DeletionHost = {
    workspace: () => ({
      deletionCatalog: async () => Result.succeed([target, watch]),
      readNote: async (_handle, path) => {
        const source = sources.find((entry) => entry.path === path)!;

        const lineEndings = path === watch && roomEndings ? roomEndings : source.lineEndings;

        return Result.succeed({ ...source, lineEndings, hasBom });
      },
      openDraft,
      deleteNote,
      saveDraft,
    }),
    draftSource: () => undefined,
    draftsToSettle: () => [],
    canSettle: () => true,
  };

  expect(await prepareDeletion(host, campaign, target)).toBeSuccess(({ occurrences, approval }) => {
    expect(occurrences).toEqual(
      blocked ? [{ source: watch, kind: "room-parent", excerpt: "parent: ../Gate.md" }] : [],
    );
    expect(Boolean(approval)).toBe(!blocked);
  });
  expect(openDraft).not.toHaveBeenCalled();
  expect(saveDraft).not.toHaveBeenCalled();
  expect(deleteNote).not.toHaveBeenCalled();
});
