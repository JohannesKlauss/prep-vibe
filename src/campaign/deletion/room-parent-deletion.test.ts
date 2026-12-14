import { Result } from "@praha/byethrow";
import { expect, test, vi } from "vite-plus/test";
import { prepareDeletion, type DeletionHost } from "./delete-note";
import { planNoteDeletion } from "./note-deletion";
import { deletionFixture } from "./deletion-fixture";
import { stageSourceChanges } from "../../drafts/source-edits";

test.each([
  { note: "Room", roomMarker: "\uFEFF", hasBom: false, expected: "unsafe" },
  { note: "Location", locationMarker: "\uFEFF", hasBom: false, expected: "clear" },
  {
    note: "both notes",
    roomMarker: "\uFEFF",
    locationMarker: "\uFEFF",
    hasBom: false,
    expected: "unsafe",
  },
  {
    note: "BOM-prefixed source",
    roomMarker: "\uFEFF",
    hasBom: true,
    expected: "unrelated",
  },
  { note: "ordinary Room", hasBom: false, expected: "clear" },
  {
    note: "Room whose parent has a shared YAML anchor",
    parentLine: "parent: &old ../Gate.md\nother: *old",
    hasBom: false,
    expected: "unsafe",
  },
  {
    note: "Room with a joined ending",
    hasBom: false,
    expected: "unsafe",
    roomType: ">-\n\n  room",
    roomEndings: ["lf", "cr", "lf", "lf", "lf", "lf", "lf"] as const,
  },
])("prepares Room parent cleanup with $note", async (scenario) => {
  const {
    roomMarker = "",
    locationMarker = "",
    parentLine = "parent: ../Gate.md",
    hasBom,
    expected,
    roomType = "room",
    roomEndings,
  } = scenario;

  const { campaign, sources, target } = deletionFixture({
    "Gate.md": `${locationMarker}---\ntype: location\n---`,
    "Rooms/Watch.md": `${roomMarker}---\ntype: ${roomType}\n# Watch metadata\n${parentLine}\nkeep: true\n---`,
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

  const review = await prepareDeletion(host, campaign, target);

  if (expected === "unsafe") {
    expect(review).toBeFailure((error) =>
      expect(error).toMatchObject({ kind: "unsafe-reference", paths: [watch] }),
    );
  } else {
    expect(review).toBeSuccess(({ occurrences, approval }) => {
      expect(occurrences).toEqual(
        expected === "clear" ? [{ source: watch, kind: "note-parent", excerpt: parentLine }] : [],
      );
      expect(approval).toBeDefined();

      const rewrites = approval.preview.rewrites;

      if (expected === "unrelated") {
        expect(rewrites).toEqual([]);
      } else {
        const changes = rewrites[0].changes.map(({ fromUtf16, toUtf16, insertLf }) => ({
          from: fromUtf16,
          to: toUtf16,
          insert: insertLf,
        }));

        const cleaned = stageSourceChanges(sources[1], changes);
        expect(cleaned.markdownLf).toBe("---\ntype: room\n# Watch metadata\nkeep: true\n---");
      }
    });
  }

  expect(openDraft).not.toHaveBeenCalled();
  expect(saveDraft).not.toHaveBeenCalled();
  expect(deleteNote).not.toHaveBeenCalled();
});

test.each([
  {
    key: "parent:",
    before: "---\n{type: room, # preserve room type\n ",
    after: " # preserve the key\n keep: true}\n---\n\nWatch.",
  },
  {
    key: "? !!str parent :",
    before: "---\n{",
    after: " false: true, type: room}\n---\n\nWatch.",
  },
  {
    key: "? !!str &association parent :",
    before: "---\n{type: room, # preserve room type\n ",
    after: " false: true}\n---\n\nWatch.",
  },
  {
    key: "parent:",
    before: "---\n{type: room, # preserve room type\n ",
    beforeComma: "\n # preserve next field\n ",
    after: " keep: true}\n---\n\nWatch.",
  },
])(
  "preserves unrelated flow YAML when clearing a Room's $key",
  ({ key, before, beforeComma = "", after }) => {
    const authored = before + key + " ../Gate.md" + beforeComma + "," + after;

    const { campaign, sources, target } = deletionFixture({
      "Gate.md": "---\ntype: location\n---",
      "Rooms/Watch.md": authored,
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
      const changes = rewrites[0].changes.map(({ fromUtf16, toUtf16, insertLf }) => ({
        from: fromUtf16,
        to: toUtf16,
        insert: insertLf,
      }));

      expect(stageSourceChanges(sources[1], changes).markdownLf).toBe(before + beforeComma + after);
    });
  },
);

test("blocks Room parent cleanup when it would change a neighboring YAML scalar", () => {
  const { campaign, sources, target } = deletionFixture({
    "Gate.md": "---\ntype: location\n---",
    "Watch.md": "---\ntype: room\nkeep: |+\n  a\nparent: Gate.md\n\nother: true\n---\n",
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Watch.md"] }),
  );
});

test.each(["location", "faction"])(
  "clears a direct %s parent in a cycle and keeps its surviving subtree",
  (type) => {
    const { campaign, sources, target } = deletionFixture({
      "Gate.md": `---\ntype: ${type}\nparent: Watch.md\n---`,
      "Watch.md": `---\ntype: ${type}\nparent: Gate.md\nkeep: true\n---`,
      "Child.md": `---\ntype: ${type === "location" ? "room" : type}\nparent: Watch.md\n---`,
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences).toEqual([
        { source: "Watch.md", kind: "note-parent", excerpt: "parent: Gate.md" },
      ]);
      expect(rewrites.map(({ path }) => path)).toEqual(["Watch.md"]);

      const changes = rewrites[0].changes.map(({ fromUtf16, toUtf16, insertLf }) => ({
        from: fromUtf16,
        to: toUtf16,
        insert: insertLf,
      }));

      expect(stageSourceChanges(sources[1], changes).markdownLf).toBe(
        `---\ntype: ${type}\nkeep: true\n---`,
      );
    });
  },
);
