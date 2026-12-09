import { Result } from "@praha/byethrow";
import fc from "fast-check";
import { expect, test, vi } from "vite-plus/test";
import * as v from "valibot";
import {
  notePath,
  revision,
  type Campaign,
  type LineEnding,
  type RangeEdit,
  type Snapshot,
} from "../../workspace/campaign-workspace";
import { planNoteDeletion } from "./note-deletion";
import { commitNoteDeletion, prepareDeletion, type DeletionHost } from "./delete-note";
import { deletionId } from "./note-deletion-contract";
import { deletionFixture as fixture } from "./deletion-fixture";
import { pfmMarker } from "../../authoring/pfm/note-protection";
import { projectPfm } from "../../authoring/pfm/pfm";
import { projectSearchPassages } from "../search/search-note-passages";
import { applySourceEditStep, persistedText, reopenedText } from "../../drafts/source-edits";

async function approveDeletion(host: DeletionHost, campaign: Campaign, target: Snapshot["path"]) {
  const reviewed = await prepareDeletion(host, campaign, target);

  if (Result.isFailure(reviewed) || !reviewed.value.approval) {
    throw new Error("Expected inline backlinks to be approved for cleanup");
  }

  return reviewed.value.approval;
}

test("plans one occurrence per authored reference across the complete catalog", () => {
  const { campaign, sources, target } = fixture({
    "Locations/Target.md": "---\ntype: location\n---\n\n[Self](Target.md)",
    "Notes/Source.md": [
      "[First](../Locations/Target.md#spot) [Second](../Locations/Target.md)",
      "",
      "[Full][dest] [dest][] [dest]",
      "",
      '[dest]: <../Locations/Target.md> "title"',
      "",
      '<NoteEmbed destination="../Locations/Target.md" />',
      "",
      '<NpcStatBlock label="Card" note="../Locations/Target.md" />',
      "",
      "`[Code](../Locations/Target.md)` [[dest]] ![[dest]] [[Locations/Target]]",
      "",
      "<!-- [Comment](../Locations/Target.md) -->",
      "",
      "```md",
      "[Fenced](../Locations/Target.md)",
      "```",
      "",
      "~~~",
      "[Tilde fence](../Locations/Target.md)",
      "~~~",
      "",
      "    [Indented code](../Locations/Target.md)",
    ].join("\n"),
    "Rooms/Source.md": "---\ntype: room\nparent: ../Locations/Target.md\n---\n",
  });

  const result = planNoteDeletion(campaign, target, sources);
  expect(Result.isSuccess(result) && result.value.occurrences).toEqual([
    {
      source: "Notes/Source.md",
      kind: "inline-link",
      excerpt: "[First](../Locations/Target.md#spot)",
    },
    { source: "Notes/Source.md", kind: "inline-link", excerpt: "[Second](../Locations/Target.md)" },
    { source: "Notes/Source.md", kind: "reference-link", excerpt: "[Full][dest]" },
    { source: "Notes/Source.md", kind: "reference-link", excerpt: "[dest][]" },
    {
      source: "Notes/Source.md",
      kind: "reference-definition",
      excerpt: '[dest]: <../Locations/Target.md> "title"',
    },
    {
      source: "Notes/Source.md",
      kind: "embed",
      excerpt: '<NoteEmbed destination="../Locations/Target.md" />',
    },
    {
      source: "Notes/Source.md",
      kind: "embed",
      excerpt: '<NpcStatBlock label="Card" note="../Locations/Target.md" />',
    },
    {
      source: "Notes/Source.md",
      kind: "inline-link",
      excerpt: "[Tilde fence](../Locations/Target.md)",
    },
    {
      source: "Notes/Source.md",
      kind: "inline-link",
      excerpt: "[Indented code](../Locations/Target.md)",
    },
    { source: "Rooms/Source.md", kind: "room-parent", excerpt: "parent: ../Locations/Target.md" },
  ]);
});

test("removes complete PFM directives while keeping surrounding source", async () => {
  const embeds = [
    '::NoteEmbed[Summary](destination="Gate.md")',
    '::NoteEmbed[Block](destination="Gate.md", anchor="e61ac0d2-8b78-4fe6-8a11-38d81dca588b")',
    '::NpcStatBlock[Card](note="Gate.md")',
  ];

  const prose = fc.string({ unit: fc.constantFrom("a", "🛰", "船", "e\u0301"), minLength: 1 });
  const kinds = fc.array(fc.constantFrom(...embeds), { minLength: 1 });

  await Promise.resolve(
    fc.assert(
      fc.property(kinds, prose, (directives, preserved) => {
        const unrelated = '<NoteEmbed destination="Other.md" />';
        const watch = [preserved, ...directives, unrelated, preserved].join("\n\n");

        const { campaign, sources, target } = fixture({
          "Gate.md": "Gate",
          "Other.md": "Other",
          "Watch.md": watch,
        });

        expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(
          ({ occurrences, rewrites }) => {
            expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(directives);
            expect(rewrites).toHaveLength(1);
            const remaining = preserved + "\n\n" + "\n".repeat(directives.length) + unrelated;
            expect(applyCleanup(watch, rewrites[0].changes)).toBe(remaining + "\n\n" + preserved);
          },
        );
      }),
    ),
  );
});

test.each(['::NoteEmbed[Summary](destination="Gate.md")', '<NoteEmbed destination="Gate.md" />'])(
  "preserves separate prose paragraphs when removing %s",
  (embed) => {
    const watch = `[**Before**](Gate.md)\n${embed}\nAfter`;
    const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(["[**Before**](Gate.md)", embed]);
      expect(applyCleanup(watch, rewrites[0].changes)).toBe("**Before**\n\nAfter");
    });
  },
);

test.each(['::NoteEmbed[Summary](destination="Gate.md")', '<NoteEmbed destination="Gate.md" />'])(
  "keeps a CR and LF separate when deleting %s",
  (embed) => {
    const { campaign, sources, target } = fixture({
      "Gate.md": "Gate",
      "Watch.md": `Before\n${embed}\nAfter`,
    });

    const watch = { ...sources[1], lineEndings: ["cr", "lf"] as const };

    expect(planNoteDeletion(campaign, target, [sources[0], watch])).toBeSuccess(({ rewrites }) => {
      const rewritten = applySourceEditStep(watch, { changes: rewrites[0].changes });

      expect(rewritten && persistedText(rewritten)).toBe("Before\r\r\nAfter");
      expect(rewritten && reopenedText(rewritten)).toBe("Before\n\nAfter");
    });
  },
);

test("keeps a removed embed's passage anchor from binding to the next paragraph", () => {
  const marker = "<!-- prep-vibe:block e61ac0d2-8b78-4fe6-8a11-38d81dca588b -->";
  const watch = `${marker}\n::NoteEmbed[Summary](destination="Gate.md")\nSurviving prose\n`;
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(watch, rewrites[0].changes)).toBe(`${marker}\n\nSurviving prose\n`);
  });
});

test.each([
  {
    context: "trailing line whitespace",
    watch: 'Before\n<NoteEmbed destination="Gate.md" />  \nAfter',
    cleaned: "Before\n  \nAfter",
  },
  {
    context: "a tight list item",
    watch: '- Before\n  <NoteEmbed destination="Gate.md" />',
    cleaned: "- Before\n  ",
  },
])("deletes a standalone HTML embed with $context", ({ watch, cleaned }) => {
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": watch });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(watch, rewrites[0].changes)).toBe(cleaned);
  });
});

test.each([
  { opener: "[", binding: "link" },
  { opener: "![", binding: "image" },
] as const)(
  "retains an unused definition if disk reopening would activate an authored $binding",
  ({ opener, binding }) => {
    const source = `> ${opener}a\n[ref]: Gate.md\n> b](Other.md)`;

    const { campaign, sources, target } = fixture({
      "Gate.md": "Gate",
      "Other.md": "Other",
      "Watch.md": source,
    });

    const path = sources[2].path;
    const watch: Snapshot = { ...sources[2], lineEndings: ["cr", "lf"] };
    const context = { campaign, path };

    expect(projectPfm(source, context).readBindings()).toBeSuccess((bindings) => {
      expect(bindings).toEqual([]);
    });
    expect(projectPfm(`> ${opener}a\n> b](Other.md)`, context).readBindings()).toBeSuccess(
      (bindings) => {
        expect(bindings).toEqual([
          expect.objectContaining({ kind: binding, destination: "Other.md" }),
        ]);
      },
    );
    expect(planNoteDeletion(campaign, target, [...sources.slice(0, 2), watch])).toBeSuccess(
      ({ occurrences, rewrites }) => {
        expect(occurrences).toEqual([]);
        expect(rewrites).toEqual([]);
      },
    );
  },
);

test("refuses an empty backlink unwrap that would merge two quotes on reopen", () => {
  const source = "> # A\n[](Gate.md)\n> # B";
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": source });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(source, rewrites[0].changes)).toBe("> # A\n\n> # B");
  });

  const mixed: Snapshot = { ...sources[1], lineEndings: ["cr", "lf"] };

  expect(planNoteDeletion(campaign, target, [sources[0], mixed])).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Watch.md"] }),
  );
});

test("cleans up a backlink after an already joined disk break", () => {
  const source = "Earlier 🛰\n\nText\n\n[Gate](Gate.md)";
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": source });
  const mixed: Snapshot = { ...sources[1], lineEndings: ["cr", "lf", "lf", "lf"] };

  expect(planNoteDeletion(campaign, target, [sources[0], mixed])).toBeSuccess(
    ({ occurrences, rewrites }) => {
      expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(["[Gate](Gate.md)"]);
      expect(applyCleanup(source, rewrites[0].changes)).toBe("Earlier 🛰\n\nText\n\nGate");
    },
  );
});

test("refuses Delete when a cached draft hides a live backlink on disk", () => {
  const cached = "> [a\n\n> b](Gate.md)";
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": cached });
  const watch: Snapshot = { ...sources[1], lineEndings: ["cr", "lf"] };
  const context = { campaign, path: watch.path };

  expect(projectPfm(cached, context).readBindings()).toBeSuccess((bindings) => {
    expect(bindings).toEqual([]);
  });
  expect(projectPfm("> [a\n> b](Gate.md)", context).readBindings()).toBeSuccess((bindings) => {
    expect(bindings).toEqual([expect.objectContaining({ kind: "link", destination: "Gate.md" })]);
  });
  expect(planNoteDeletion(campaign, target, [sources[0], watch])).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Watch.md"] }),
  );
});

test.each([
  { name: "BOM-less", hasBom: false, allowed: false },
  { name: "BOM-prefixed", hasBom: true, allowed: true },
  { name: "unknown provenance", hasBom: undefined, allowed: false },
])("checks a saved leading marker before Delete for $name notes", async ({ hasBom, allowed }) => {
  const cached = "\uFEFF[ref]: Gate.md\n\n[Gate][ref]";
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": cached });
  const watch: Snapshot = { ...sources[1], hasBom };
  const deleteNote = vi.fn<ReturnType<DeletionHost["workspace"]>["deleteNote"]>();
  const openDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["openDraft"]>();
  const saveDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["saveDraft"]>();

  const host: DeletionHost = {
    workspace: () => ({
      deletionCatalog: async () => Result.succeed([target, watch.path]),
      readNote: async (_handle, path) => Result.succeed(path === watch.path ? watch : sources[0]),
      openDraft,
      deleteNote,
      saveDraft,
    }),
    draftSource: () => undefined,
    draftsToSettle: () => [],
    canSettle: () => true,
  };

  const review = await prepareDeletion(host, campaign, target);

  if (allowed) {
    expect(review).toBeSuccess(({ occurrences, approval }) => {
      expect(occurrences).toEqual([]);
      expect(approval).toBeDefined();
    });
  } else {
    expect(review).toBeFailure((error) =>
      expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Watch.md"] }),
    );
  }

  expect(openDraft).not.toHaveBeenCalled();
  expect(deleteNote).not.toHaveBeenCalled();
  expect(saveDraft).not.toHaveBeenCalled();
});

test("keeps a selected link's offsets after a literal leading marker and joined disk break", () => {
  const cached = "\uFEFFEarlier 🛰\n\n[Gate](Gate.md)";
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": cached });
  const watch: Snapshot = { ...sources[1], lineEndings: ["cr", "lf"], hasBom: false };

  expect(planNoteDeletion(campaign, target, [sources[0], watch])).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(cached, rewrites[0].changes)).toBe("\uFEFFEarlier 🛰\n\nGate");
  });
});

test("keeps an authored leading marker behind an existing file BOM", () => {
  const source = "[\uFEFF# abc](Gate.md)";
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Watch.md": source });
  const watch: Snapshot = { ...sources[1], hasBom: true };

  expect(planNoteDeletion(campaign, target, [sources[0], watch])).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(source, rewrites[0].changes)).toBe("\uFEFF# abc");
  });
});

type MixedCleanupEntry = { label: string; gap: LineEnding; image: boolean };

const mixedCleanupEntry: fc.Arbitrary<MixedCleanupEntry> = fc.record({
  label: fc.string({ unit: fc.constantFrom("🧭", "路", "é", "e\u0301"), minLength: 1 }),
  gap: fc.constantFrom<LineEnding>("lf", "crlf", "cr"),
  image: fc.boolean(),
});

const endingBytes = { lf: "\n", crlf: "\r\n", cr: "\r" };

function mixedCleanupRows({ label, gap, image }: MixedCleanupEntry, index: number) {
  const definition = `[gate-${index}]: Gate.md`;
  const gateUse = `[**${label}**][gate-${index}]`;
  const survivor = `${image ? "!" : ""}[Watch ${label}](Other.md)`;

  return {
    definition,
    gateUse,
    rows: [
      { text: `> [${label}`, ending: "cr" },
      { text: "", ending: "lf" },
      { text: "> lookout](Other.md)", ending: "lf" },
      { text: "", ending: gap },
      { text: `${gateUse} ${survivor}`, cleaned: `**${label}** ${survivor}`, ending: "lf" },
      { text: "", ending: gap },
      { text: definition, cleaned: "", ending: "lf" },
      { text: "", ending: "lf" },
    ] satisfies { text: string; cleaned?: string; ending: LineEnding }[],
  };
}

function expectBindings(
  markdown: string,
  context: Parameters<typeof projectPfm>[1],
  expected: ReadonlyArray<readonly string[]>,
) {
  expect(projectPfm(markdown, context).readBindings()).toBeSuccess((bindings) => {
    expect(bindings.map(({ kind, destination }) => [kind, destination])).toEqual(expected);
  });
}

test("keeps authored edits and each view's known bindings across mixed endings", () => {
  fc.assert(
    fc.property(fc.array(mixedCleanupEntry, { minLength: 2, maxLength: 5 }), (entries) => {
      const sections = entries.map(mixedCleanupRows);
      const rows = sections.flatMap(({ rows }) => rows);
      const source = rows.map(({ text }) => text + "\n").join("");

      const { campaign, sources, target } = fixture({
        "Gate.md": "Gate",
        "Other.md": "Other",
        "Watch.md": source,
      });

      const lineEndings = rows.map(({ ending }) => ending);
      const watch = { ...sources[2], lineEndings };
      const catalog = [sources[0], sources[1], watch];
      const context = { campaign, path: watch.path };

      const stagedBindings = entries.map(({ image }) => [image ? "image" : "link", "Other.md"]);

      const reopenedBindings = stagedBindings.flatMap((survivor) => [
        ["link", "Other.md"],
        survivor,
      ]);

      expect(planNoteDeletion(campaign, target, catalog)).toBeSuccess(
        ({ occurrences, rewrites }) => {
          expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(
            sections.flatMap(({ gateUse, definition }) => [gateUse, definition]),
          );

          const { changes } = rewrites[0];
          const staged = applyCleanup(source, changes);
          const expected = rows.map(({ text, cleaned }) => cleaned ?? text);

          expect(staged).toBe(expected.join("\n") + "\n");
          expect(
            changes.every(
              ({ fromUtf16, toUtf16 }) => !source.slice(fromUtf16, toUtf16).includes("\n"),
            ),
          ).toBe(true);

          const saved = staged
            .split("\n")
            .map((line, index) => line + (endingBytes[lineEndings[index]] ?? ""))
            .join("");

          expect(saved).toBe(
            rows.map(({ ending }, index) => expected[index] + endingBytes[ending]).join(""),
          );
          expectBindings(staged, context, stagedBindings);
          expectBindings(saved.replace(/\r\n?/g, "\n"), context, reopenedBindings);
        },
      );

      expect(planNoteDeletion(campaign, sources[1].path, catalog)).toBeFailure((error) =>
        expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Watch.md"] }),
      );
    }),
  );
});

test("uses the pending draft endings for the read-only Delete preview", async () => {
  const source = "[Gate](Gate.md)\n\n> [a\n[ref]: Gate.md\n> b](Other.md)";

  const { campaign, sources, target } = fixture({
    "Gate.md": "Gate",
    "Other.md": "Other",
    "Watch.md": source,
  });

  const persisted = sources[2];
  const openDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["openDraft"]>();
  const deleteNote = vi.fn<ReturnType<DeletionHost["workspace"]>["deleteNote"]>();
  const saveDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["saveDraft"]>();

  const host: DeletionHost = {
    workspace: () => ({
      deletionCatalog: async () => Result.succeed(sources.map(({ path }) => path)),
      readNote: async (_handle, path) =>
        Result.succeed(sources.find((source) => source.path === path)!),
      openDraft,
      deleteNote,
      saveDraft,
    }),
    draftSource: (path) =>
      path === persisted.path
        ? {
            draft: { savedRevision: persisted.revision },
            markdownLf: source,
            lineEndings: ["lf", "lf", "cr", "lf"],
          }
        : undefined,
    draftsToSettle: () => [],
    canSettle: () => true,
  };

  expect(await prepareDeletion(host, campaign, target)).toBeSuccess(({ occurrences, approval }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(["[Gate](Gate.md)"]);
    expect(applyCleanup(source, approval!.preview.rewrites[0].changes)).toBe(
      "Gate\n\n> [a\n[ref]: Gate.md\n> b](Other.md)",
    );
  });
  expect(openDraft).not.toHaveBeenCalled();
  expect(deleteNote).not.toHaveBeenCalled();
  expect(saveDraft).not.toHaveBeenCalled();
});

test("refuses a preview when a catalog source is missing", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Unreadable.md": "Source",
  });

  const plan = planNoteDeletion(campaign, target, sources.slice(0, 1));
  expect(Result.isFailure(plan) && plan.error).toMatchObject({
    kind: "unreadable-notes",
    paths: ["Unreadable.md"],
  });
});

const uncertainty = {
  kind: "recovery-needed",
  message: "Prep Vibe couldn’t confirm the note save.",
} as const;

const recoveryWarning = "The note was saved, but Prep Vibe couldn’t retire its recovery copy.";
const writeFault = { kind: "write-failed", message: "Couldn’t write the note." } as const;
const remainingSources = ["Other.md", "Last.md"];

function deletionReceipt(target: Snapshot["path"]) {
  return {
    target,
    deletionId: v.parse(deletionId, "f09d576e-ef81-4459-a824-28f148109ce4"),
    rewrites: [] as const,
  };
}

test.each([
  { name: "Trash fails", trashFails: true, calls: [], cleaned: [] },
  {
    name: "cleanup fails",
    calls: ["Source.md", "Other.md"],
    cleaned: ["**First** Archive\n\n"],
    failure: { kind: "incomplete", paths: remainingSources, message: writeFault.message },
  },
  {
    name: "the workspace cannot confirm a cleanup save",
    calls: ["Source.md", "Other.md"],
    cleaned: ["**First** Archive\n\n"],
    unconfirmed: true,
    failure: {
      kind: "incomplete",
      paths: remainingSources,
      message: "Prep Vibe confirmed that “Other.md” still has its original content.",
    },
  },
  {
    name: "cleanup succeeds",
    calls: ["Source.md", "Other.md", "Last.md"],
    cleaned: ["**First** Archive\n\n", "Another", "Last"],
  },
])(
  "deletes before saving backlink cleanup when $name",
  async ({ trashFails, calls, cleaned, failure, unconfirmed }) => {
    const { campaign, target, sources } = fixture({
      "Target Note.md": "# Target",
      "Source.md":
        "[**First**][log] [Archive](Target%20Note.md)\n\n[log]: Target%20Note.md#heading",
      "Other.md": "[Another](Target%20Note.md)",
      "Last.md": "[Last](Target%20Note.md)",
    });

    const receipt = deletionReceipt(target);

    const deleteNote = vi.fn<ReturnType<DeletionHost["workspace"]>["deleteNote"]>(async () =>
      trashFails ? Result.fail(writeFault) : Result.succeed(receipt),
    );

    const saveDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["saveDraft"]>(async ({ path }) =>
      failure?.paths.includes(path)
        ? Result.fail(unconfirmed ? uncertainty : writeFault)
        : Result.succeed({ revision: v.parse(revision, "b".repeat(64)), recoveryWarning }),
    );

    const host: DeletionHost = {
      workspace: () => ({
        deletionCatalog: async () => Result.succeed(sources.map(({ path }) => path)),
        readNote: async (_handle, path) =>
          Result.succeed(sources.find((source) => source.path === path)!),
        openDraft: async (_handle, path) =>
          Result.succeed({
            kind: "ready",
            snapshot: sources.find((source) => source.path === path)!,
          }),
        deleteNote,
        saveDraft,
      }),
      draftsToSettle: () => [],
      canSettle: () => true,
      draftSource: () => undefined,
    };

    const approval = await approveDeletion(host, campaign, target);
    const result = await commitNoteDeletion(host, approval);
    expect(deleteNote).toHaveBeenCalledWith(expect.objectContaining({ target, rewrites: [] }));

    if (trashFails) {
      expect(saveDraft).not.toHaveBeenCalled();
      expect(result).toBeFailure((error) => expect(error).toEqual(writeFault));
    } else {
      expect(deleteNote).toHaveBeenCalledBefore(saveDraft);
      expect(saveDraft.mock.calls.map(([request]) => request.path)).toEqual(calls);
      expect(result).toBeSuccess(({ receipt: deleted, rewrites, cleanupFailure }) => {
        expect(deleted).toEqual(receipt);
        expect(rewrites.map(({ snapshot }) => snapshot.markdownLf)).toEqual(cleaned);
        expect(rewrites.map(({ recoveryWarning }) => recoveryWarning)).toEqual(
          cleaned.map(() => recoveryWarning),
        );
        expect(cleanupFailure).toEqual(failure);
      });
    }
  },
);

test("reports the workspace error when opening a cleanup source fails after Trash", async () => {
  const { campaign, target, sources } = fixture({
    "Gate.md": "Gate",
    "Watch.md": "[Backlink](Gate.md)",
    "Z.md": "[Later](Gate.md)",
  });

  const fault = {
    kind: "recovery-needed",
    message: "Prep Vibe couldn’t access its saved campaign state.",
  } as const;

  const receipt = deletionReceipt(target);

  const openDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["openDraft"]>(async () =>
    Result.fail(fault),
  );

  const readNote = vi.fn<ReturnType<DeletionHost["workspace"]>["readNote"]>(async (_handle, path) =>
    Result.succeed(sources.find((source) => source.path === path)!),
  );

  const saveDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["saveDraft"]>();

  const host: DeletionHost = {
    workspace: () => ({
      deletionCatalog: async () => Result.succeed(sources.map(({ path }) => path)),
      readNote,
      openDraft,
      deleteNote: async () => Result.succeed(receipt),
      saveDraft,
    }),
    draftsToSettle: () => [],
    canSettle: () => true,
    draftSource: () => undefined,
  };

  const approval = await approveDeletion(host, campaign, target);

  readNote.mockClear();

  const result = await commitNoteDeletion(host, approval);

  expect(openDraft.mock.calls.map(([, path]) => path)).toEqual(["Watch.md"]);
  expect(readNote).not.toHaveBeenCalled();
  expect(saveDraft).not.toHaveBeenCalled();
  expect(result).toBeSuccess(({ cleanupFailure, receipt: deleted, rewrites }) => {
    expect(deleted).toEqual(receipt);
    expect(rewrites).toEqual([]);
    expect(cleanupFailure).toEqual({
      kind: "incomplete",
      message: fault.message,
      paths: ["Watch.md", "Z.md"],
    });
  });
});

const cleanupObservations = [
  { markdown: "planned", revised: true, mixed: "original", outcome: "interrupted" },
  { markdown: "original", revised: false, mixed: "original", outcome: "incomplete" },
  { markdown: "planned", revised: false, mixed: "original", outcome: "unconfirmed" },
  { markdown: "planned", revised: true, mixed: "rotated", outcome: "unconfirmed" },
  { markdown: "planned", revised: true, mixed: "truncated", outcome: "unconfirmed" },
  { markdown: "original", revised: true, mixed: "original", outcome: "unconfirmed" },
  { markdown: "original", revised: false, mixed: "rotated", outcome: "unconfirmed" },
  { markdown: "other", revised: true, mixed: "original", outcome: "unconfirmed" },
] as const;

const cleanupLabels = fc.string({ unit: fc.constantFrom("A", "é", "山", "🌊"), minLength: 1 });

const mixedEndings = fc.shuffledSubarray<LineEnding>(["lf", "crlf", "cr"], {
  minLength: 3,
  maxLength: 3,
});

test.each(cleanupObservations)(
  "treats a $markdown snapshot with revised=$revised and $mixed endings as $outcome",
  async ({ markdown, revised, mixed, outcome }) => {
    await fc.assert(
      fc.asyncProperty(cleanupLabels, mixedEndings, async (label, lineEndings) => {
        const tail = "\nKeep\n\nTail";

        const { campaign, target, sources } = fixture({
          "Gate.md": "Gate",
          "Watch.md": `[${label}](Gate.md)${tail}`,
          "Z.md": "[Later](Gate.md)",
        });

        const original = { ...sources[1], lineEndings };

        const texts = {
          planned: label + tail,
          original: original.markdownLf,
          other: "Other" + tail,
        };

        const endings = {
          original: lineEndings,
          rotated: [lineEndings[1], lineEndings[2], lineEndings[0]],
          truncated: lineEndings.slice(0, -1),
        };

        const observed = {
          path: original.path,
          revision: revised ? v.parse(revision, "b".repeat(64)) : original.revision,
          markdownLf: texts[markdown],
          lineEndings: endings[mixed],
        };

        const receipt = deletionReceipt(target);
        const verificationReads: string[] = [];

        const saveDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["saveDraft"]>(async () =>
          Result.fail(uncertainty),
        );

        const host: DeletionHost = {
          workspace: () => ({
            deletionCatalog: async () => Result.succeed(sources.map(({ path }) => path)),
            readNote: async (_handle, path) => {
              if (saveDraft.mock.calls.length) {
                verificationReads.push(path);

                return Result.succeed(observed);
              }

              return Result.succeed(
                path === original.path ? original : sources.find((source) => source.path === path)!,
              );
            },
            openDraft: async () => Result.succeed({ kind: "ready", snapshot: original }),
            deleteNote: async () => Result.succeed(receipt),
            saveDraft,
          }),
          draftsToSettle: () => [],
          canSettle: () => true,
          draftSource: () => undefined,
        };

        const approval = await approveDeletion(host, campaign, target);
        const result = await commitNoteDeletion(host, approval);
        const saved = outcome === "interrupted";

        expect(saveDraft.mock.calls.map(([request]) => request.path)).toEqual(["Watch.md"]);
        expect(verificationReads).toEqual(["Watch.md"]);
        expect(result).toBeSuccess(({ cleanupFailure, receipt: deleted, rewrites }) => {
          expect(deleted).toEqual(receipt);
          expect(rewrites.map(({ snapshot }) => snapshot)).toEqual(saved ? [observed] : []);
          expect(cleanupFailure).toMatchObject({
            kind: outcome,
            paths: saved ? ["Z.md"] : ["Watch.md", "Z.md"],
          });
        });
      }),
    );
  },
);

test.each([
  { ending: "crlf", outcome: "interrupted" },
  { ending: "lf", outcome: "unconfirmed" },
] as const)(
  "verifies a dropped save reply against a persisted $ending ending",
  async ({ ending, outcome }) => {
    const { campaign, target, sources } = fixture({
      "Gate.md": "Gate",
      "Watch.md": "[Gate][ref]\n\n[ref]: Gate.md\n\nSurvivor",
      "Z.md": "[Later](Gate.md)",
    });

    const original: Snapshot = { ...sources[1], lineEndings: ["lf", "cr", "lf", "lf"] };
    const savedRevision = v.parse(revision, "b".repeat(64));
    const receipt = deletionReceipt(target);

    const saved = vi.fn<ReturnType<DeletionHost["workspace"]>["saveDraft"]>(async () =>
      Result.fail(uncertainty),
    );

    const host: DeletionHost = {
      workspace: () => ({
        deletionCatalog: async () => Result.succeed(sources.map(({ path }) => path)),
        readNote: async (_handle, path) => {
          if (path !== original.path) {
            return Result.succeed(sources.find((source) => source.path === path)!);
          }

          return Result.succeed(
            saved.mock.calls.length
              ? {
                  ...original,
                  revision: savedRevision,
                  markdownLf: "Gate\n\n\nSurvivor",
                  lineEndings: ["lf", ending, "lf"],
                }
              : original,
          );
        },
        openDraft: async () => Result.succeed({ kind: "ready", snapshot: original }),
        deleteNote: async () => Result.succeed(receipt),
        saveDraft: saved,
      }),
      draftsToSettle: () => [],
      canSettle: () => true,
      draftSource: () => undefined,
    };

    const approval = await approveDeletion(host, campaign, target);
    const result = await commitNoteDeletion(host, approval);

    expect(saved.mock.calls.map(([request]) => request.path)).toEqual(["Watch.md"]);
    expect(applyCleanup(original.markdownLf, saved.mock.calls[0][0].steps[0].changes)).toBe(
      "Gate\n\n\n\nSurvivor",
    );
    expect(result).toBeSuccess(({ cleanupFailure, rewrites }) => {
      expect(cleanupFailure?.kind).toBe(outcome);
      expect(rewrites.map(({ snapshot }) => snapshot)).toEqual(
        outcome === "interrupted"
          ? [{ ...original, revision: savedRevision, markdownLf: "Gate\n\n\n\nSurvivor" }]
          : [],
      );
    });
  },
);

function applyCleanup(markdownLf: string, changes: readonly RangeEdit[]) {
  let actual = markdownLf;

  for (const { fromUtf16, toUtf16, insertLf } of [...changes].reverse()) {
    actual = actual.slice(0, fromUtf16) + insertLf + actual.slice(toUtf16);
  }

  return actual;
}

test(
  "cleans up full and collapsed references while preserving surviving bindings",
  { timeout: 15_000 },
  () => {
    const label = fc.string({ unit: fc.constantFrom("a", "🛰", "船", "e\u0301"), minLength: 1 });

    fc.assert(
      fc.property(label, fc.boolean(), (authored, uppercase) => {
        const key = uppercase ? "LOG" : "log";
        const full = `[**${authored}**][${key}]`;
        const collapsed = `[${key}][]`;
        const shared = "[Shared link][image]";
        const mixed = "[Inline](Target.md)";
        const surviving = "![Map][image] [Surviving link][keep]";

        const definitions = [
          '[log]: <Target.md> "Tablet entry"',
          "[LOG]: Other.md",
          "[image]: Target.md#map",
          "[IMAGE]: Other.md",
          "[keep]: Other.md#anchor",
          "[KEEP]: Target.md",
          '[unused]: <Other.md> "Unused definition"',
        ];

        const literal = "<!-- [log]: Other.md -->";

        const source = [
          `${full} and ${collapsed} and ${mixed} and ${shared}.`,
          "",
          surviving,
          "",
          ...definitions,
          "",
          literal,
        ].join("\n");

        const { campaign, sources, target } = fixture({
          "Target.md": "Target",
          "Source.md": source,
          "Other.md": "Other",
        });

        expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(
          ({ occurrences, rewrites }) => {
            expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([
              full,
              collapsed,
              mixed,
              shared,
              definitions[0],
              definitions[5],
            ]);
            expect(applyCleanup(source, rewrites[0].changes)).toBe(
              [
                `**${authored}** and ${key} and Inline and Shared link.`,
                "",
                surviving,
                "",
                "",
                definitions[1],
                definitions[2],
                definitions[3],
                definitions[4],
                "",
                definitions[6],
                "",
                literal,
              ].join("\n"),
            );
          },
        );
      }),
    );
  },
);

test("treats a link-shaped image description as structured text", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": "Log entry: rain and high tide. ![Alt [Inner](Target.md)](photo.png)",
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences).toEqual([]);
    expect(rewrites).toEqual([]);
  });
});

test("cleans up a definition unused by native image description syntax", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Other.md": "Other",
    "Source.md": "![Caption [Archive]](map.png)\n\n[archive]: Target.md\n[ARCHIVE]: Other.md",
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(["[archive]: Target.md"]);
    expect(applyCleanup(sources[2].markdownLf, rewrites[0].changes)).toContain(
      "![Caption [Archive]](map.png)",
    );
  });
});

test("keeps literal brackets in definition titles and code while unwrapping a nested reference", () => {
  const source =
    `[Log entry][log]\n\n> [log]: <Target.md> "[Literal title][keep]"\n\n[keep]: Other.md "Keep [authored][log]"\n\n` +
    "`[Literal][log]`";

  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Other.md": "Other",
    "Source.md": source,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([
      "[Log entry][log]",
      '[log]: <Target.md> "[Literal title][keep]"',
    ]);
    expect(applyCleanup(source, rewrites[0].changes)).toBe(
      'Log entry\n\n> \n\n[keep]: Other.md "Keep [authored][log]"\n\n`[Literal][log]`',
    );
  });
});

test("keeps Delete unavailable and reports every source with an unsafe reference", async () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "North.md": "[----][ref]\n\n[ref]: Target.md",
    "South.md": "[&][ref]amp;\n\n[ref]: Target.md",
    "West.md": "[\uFEFF](Target.md)[ref]: Other.md\n\n[Other][ref]",
    "East.md": "[\uFEFF](Target.md)[ref]: Other.md\n\n![Other][ref]",
    "Tower.md": "[\uFEFF# abc](Target.md)",
    "Other.md": "Other",
  });

  const deleteNote = vi.fn<ReturnType<DeletionHost["workspace"]>["deleteNote"]>();
  const openDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["openDraft"]>();
  const saveDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["saveDraft"]>();

  const host: DeletionHost = {
    workspace: () => ({
      deletionCatalog: async () => Result.succeed(sources.map(({ path }) => path)),
      readNote: async (_handle, path) =>
        Result.succeed(sources.find((source) => source.path === path)!),
      openDraft,
      deleteNote,
      saveDraft,
    }),
    draftSource: () => undefined,
    draftsToSettle: () => [],
    canSettle: () => true,
  };

  expect(await prepareDeletion(host, campaign, target)).toBeFailure((error) =>
    expect(error).toMatchObject({
      kind: "unsafe-reference",
      paths: ["North.md", "South.md", "West.md", "East.md", "Tower.md"],
    }),
  );
  expect(deleteNote).not.toHaveBeenCalled();
  expect(openDraft).not.toHaveBeenCalled();
  expect(saveDraft).not.toHaveBeenCalled();
});

test.each([
  { noteKind: "marked", marked: true, deleteRawDestination: false },
  { noteKind: "unmarked", marked: false, deleteRawDestination: false },
  { noteKind: "marked", marked: true, deleteRawDestination: true },
])(
  "honors raw reference destinations in $noteKind notes, raw target $deleteRawDestination",
  async ({ marked, deleteRawDestination }) => {
    const stem = fc.string({ unit: fc.constantFrom("a", "船", "é"), minLength: 1 });

    await Promise.resolve(
      fc.assert(
        fc.property(stem, (name) => {
          const rawDestination = `${name}&amp;.md`;
          const decoded = `${name}&.md`;
          const definition = `[log]: ${rawDestination}`;
          const header = marked ? `${pfmMarker}\n` : "";
          const source = `${header}[Label][log]\n\n${definition}`;

          const files = deleteRawDestination
            ? { [rawDestination]: "Literal", [decoded]: "Decoded", "Source.md": source }
            : { [decoded]: "Decoded", "Source.md": source };

          const { campaign, sources, target } = fixture(files);
          const path = v.parse(notePath, "Source.md");
          const { inline } = projectPfm(source, { campaign, path }).projection;

          const projected = inline.flatMap((span) =>
            span.kind === "link" && span.target.kind === "campaign-note" ? [span.target.path] : [],
          );

          expect(projected).toEqual(deleteRawDestination ? [target] : []);

          expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(
            ({ occurrences, rewrites }) => {
              if (deleteRawDestination) {
                expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([
                  "[Label][log]",
                  definition,
                ]);
                expect(applyCleanup(source, rewrites[0].changes)).toBe(`${header}Label\n\n`);

                return;
              }

              expect(occurrences).toEqual([]);
              expect(rewrites).toEqual([]);
            },
          );
        }),
      ),
    );
  },
);

test.each([
  { source: "[ A](Gate.md) [B](Bridge.md)", cleaned: " A [B](Bridge.md)", keepsBridge: true },
  { source: "[ ](Gate.md)\n\n[B](Bridge.md)", cleaned: " \n\n[B](Bridge.md)", keepsBridge: true },
  { source: "# [ A ](Gate.md)", cleaned: "#  A " },
  { source: "# [A ](Gate.md)", cleaned: "# A " },
  { source: "# [ A](Gate.md) [B](Bridge.md)", cleaned: "#  A [B](Bridge.md)", keepsBridge: true },
  { source: "- [ A ](Gate.md)", cleaned: "-  A " },
])("preserves authored block-edge spaces in $source", ({ source, cleaned, keepsBridge }) => {
  const { campaign, sources, target } = fixture({
    "Gate.md": "Gate",
    "Bridge.md": "Bridge",
    "Watch.md": source,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    const actual = applyCleanup(source, rewrites[0].changes);
    const context = { campaign, path: sources[2].path };

    expect(actual).toBe(cleaned);
    expect(projectPfm(actual, context).readBindings()).toBeSuccess((bindings) => {
      expect(bindings.map(({ destination }) => destination)).toEqual(
        keepsBridge ? ["Bridge.md"] : [],
      );
    });
  });
});

test("preserves authored field key syntax while cleaning up the editable value", () => {
  const source = ":::InfoBox[T]\n\n- *[A][ref]:* [B][ref]\n\n:::\n\n[ref]: Gate.md";
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Source.md": source });
  const document = projectPfm(source, { campaign, path: sources[1].path });

  expect(document.readPassages().map(({ text }) => text)).toEqual(["T", "[A][ref]: B"]);
  expect(document.projection.inline.filter(({ kind }) => kind === "link")).toHaveLength(1);
  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(["[B][ref]", "[ref]: Gate.md"]);
    expect(applyCleanup(source, rewrites[0].changes)).toBe(
      ":::InfoBox[T]\n\n- *[A][ref]:* B\n\n:::\n\n",
    );
  });
});

test("rejects an unlink that would change a custom block from prose to fields", () => {
  const source = ":::InfoBox[T]\n\n- *[A:](Gate.md)* b\n\n:::";
  const { campaign, sources, target } = fixture({ "Gate.md": "Gate", "Source.md": source });

  expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Source.md"] }),
  );
});

test("keeps a native reference label containing percent characters unresolved in every view", () => {
  const source = `[Gate][r%%hidden%%ef]

[ref]: Target.md`;

  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": source,
  });

  const note = campaign.notes[1];
  const context = { campaign, path: note.path };
  const document = projectPfm(source, context);
  const reading = document.read();

  expect(document.projection.inline).toEqual([]);
  expect(reading).toMatchObject({ kind: "pfm", safeSource: source });
  expect(
    projectSearchPassages(
      {
        note,
        document,
        markdownLf: source,
        version: { kind: "saved", revision: sources[1].revision },
      },
      context,
    ).map(({ text }) => text),
  ).toEqual(["[Gate][r%%hidden%%ef]"]);
  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.every(({ kind }) => kind === "reference-definition")).toBe(true);
    expect(applyCleanup(source, rewrites[0]?.changes ?? [])).toContain("[Gate][r%%hidden%%ef]");
  });
});

test.each(["\n", "\n\n"])(
  "cleans up a marked reader inline link after an HTML tag separated by %j",
  (separator) => {
    const inline = "[Label](Target.md)";
    const literal = "\n\n```md\n[Fenced](Target.md)\n```\n\n`[Code](Target.md)`";
    const prefix = `${pfmMarker}\n\n<div>${separator}`;
    const source = prefix + inline + literal;

    const { campaign, sources, target } = fixture({
      "Target.md": "Target",
      "Source.md": source,
    });

    const context = { campaign, path: sources[1].path };
    const reading = projectPfm(source, context).read();

    if (reading.kind !== "pfm")
      throw new Error("Expected the note to have a PFM reader projection.");

    expect(
      projectPfm(reading.safeSource, context).projection.inline.filter(
        ({ kind }) => kind === "link",
      ),
    ).toEqual([
      expect.objectContaining({
        target: expect.objectContaining({ kind: "campaign-note", path: target }),
      }),
    ]);

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences).toEqual([{ source: "Source.md", kind: "inline-link", excerpt: inline }]);
      expect(applyCleanup(source, rewrites[0].changes)).toBe(prefix + "Label" + literal);
    });
  },
);

test.each([
  {
    name: "nested bracket text after an unclosed tag",
    literal: "<div>\n[La[bel]](Target.md)",
  },
  {
    name: "multiline link text after an unclosed tag",
    literal: "<div>\n[Label](\nTarget.md)",
  },
  { name: "closed HTML", literal: "<div>\n[Label](Target.md)\n</div>" },
])("preserves $name before a separate live link", ({ literal }) => {
  const prefix = `${pfmMarker}\n\n${literal}\n\n`;
  const source = prefix + "[Safe](Target.md)";
  const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });
  const context = { campaign, path: sources[1].path };
  const reading = projectPfm(source, context).read();

  if (reading.kind !== "pfm") throw new Error("Expected the note to have a PFM reader projection.");

  expect(projectPfm(reading.safeSource, context).projection.inline).toEqual([
    expect.objectContaining({ kind: "link", target: expect.objectContaining({ path: target }) }),
  ]);
  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(["[Safe](Target.md)"]);
    expect(applyCleanup(source, rewrites[0].changes)).toBe(prefix + "Safe");
  });
});

test.each([
  {
    use: "[Label][ref]",
    first: "[Label][ref]",
    second: "[ref]: Target.md",
    cleaned: "Label\n\n",
  },
  {
    use: "[Label][ref]",
    first: "[ref]: Target.md",
    second: "[Label][ref]",
    cleaned: "\n\nLabel",
  },
  {
    use: "[ref][]",
    first: "[ref][]",
    second: "[ref]: Target.md",
    cleaned: "ref\n\n",
  },
  {
    use: "[ref][]",
    first: "[ref]: Target.md",
    second: "[ref][]",
    cleaned: "\n\nref",
  },
])(
  "cleans up a marked reference after an HTML tag when $first comes first",
  ({ use, first, second, cleaned }) => {
    const prefix = `${pfmMarker}\n\n<div>\n`;
    const source = `${prefix}${first}\n\n${second}`;
    const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences).toEqual(
        [first, second].map((excerpt) => ({
          source: "Source.md",
          kind: excerpt === use ? "reference-link" : "reference-definition",
          excerpt,
        })),
      );
      expect(applyCleanup(source, rewrites[0].changes)).toBe(prefix + cleaned);
    });
  },
);

test("cleans up a live unmarked inline link after an HTML tag along with a reference", () => {
  const source = "<div>\n[Inline](Target.md)\n\n[Ref][ref]\n\n[ref]: Target.md";
  const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([
      "[Inline](Target.md)",
      "[Ref][ref]",
      "[ref]: Target.md",
    ]);
    expect(applyCleanup(source, rewrites[0].changes)).toBe("<div>\nInline\n\nRef\n\n");
  });
});

test.each([
  {
    name: "a preceding concealed line",
    prefix: "<!-- Private note -->\n",
    label: "**Label**",
    suffix: "",
  },
  {
    name: "a following checkbox and code fence",
    prefix: "",
    label: "Log",
    suffix: "\n\n- [ ] Keep the watch\n\n```text\nSignal\n```",
  },
  {
    name: "concealed text at the label start",
    prefix: "",
    label: "%%hidden%%My label",
    suffix: "",
  },
  { name: "concealed text at the label end", prefix: "", label: "My label%%hidden%%", suffix: "" },
])("cleans up a reference while preserving $name", ({ prefix, label, suffix }) => {
  const header = `${pfmMarker}\n${prefix}`;
  const use = `[${label}][ref]`;
  const source = `${header}${use}${suffix}\n\n[ref]: Target.md`;

  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": source,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([use, "[ref]: Target.md"]);
    expect(applyCleanup(source, rewrites[0].changes)).toBe(`${header}${label}${suffix}\n\n`);
  });
});

test.each([
  { syntax: "a thematic break from a reference", source: "[----][ref]\n\n[ref]: Target.md" },
  { syntax: "a thematic break from an inline link", source: "[----](Target.md)" },
  { syntax: "a list from an inline link", source: "[- A](Target.md)" },
  { syntax: "a literal backslash from a hard break", source: "[A\\\n](Target.md)" },
  { syntax: "PFM subscript", source: "[~word][ref]~\n\n[ref]: Target.md" },
  { syntax: "an entity", source: "[&](Target.md)amp;" },
])("rejects an unlink that would create $syntax", ({ source }) => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": source,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Source.md"] }),
  );
});

test.each(["", `${pfmMarker}\n`])(
  "leaves unsupported nested brackets alone when unwrapping a neighbor after header %j",
  (header) => {
    const inline = "[brack[et]](Target.md)";
    const reference = "[Archive][ref]";
    const source = `${header}${inline} ${reference}\n\n[ref]: Target.md`;

    const { campaign, sources, target } = fixture({
      "Target.md": "Target",
      "Source.md": source,
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences.map(({ kind, excerpt }) => ({ kind, excerpt }))).toEqual([
        { kind: "reference-link", excerpt: reference },
        { kind: "reference-definition", excerpt: "[ref]: Target.md" },
      ]);
      expect(applyCleanup(source, rewrites[0].changes)).toBe(`${header}${inline} Archive\n\n`);
    });
  },
);

test.each([
  {
    label: "marked inline with the target in its image description",
    marked: true,
    suffix: "(Target.md)",
    innerTarget: "Target.md",
  },
  {
    label: "marked inline with another destination in its image description",
    marked: true,
    suffix: "(Target.md)",
    innerTarget: "Other.md",
  },
  {
    label: "unmarked inline with another destination in its image description",
    marked: false,
    suffix: "(Target.md)",
    innerTarget: "Other.md",
  },
  {
    label: "marked reference with a shared definition",
    marked: true,
    suffix: "[ref]",
    innerTarget: "Target.md",
  },
])(
  "preserves nested image text and bindings while unlinking a $label",
  ({ marked, suffix, innerTarget }) => {
    const header = marked ? `${pfmMarker}\n` : "";
    const inner = "Outer ![alt [Inner][ref]](map.png)";
    const outer = `[${inner}]${suffix}`;
    const definition = `[ref]: ${innerTarget}`;
    const source = `${header}${outer}\n\n${definition}`;

    const { campaign, sources, target } = fixture({
      "Target.md": "Target",
      "Other.md": "Other",
      "Source.md": source,
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([outer]);
      expect(applyCleanup(source, rewrites[0].changes)).toBe(`${header}${inner}\n\n${definition}`);
    });
  },
);

test.each([
  {
    name: "distinct raw labels with a missing destination",
    body: "[Keep me][ss]\n\n[ß]: Target.md\n[ss]: Missing.md",
    excerpts: ["[ß]: Target.md"],
    cleaned: "[Keep me][ss]\n\n\n[ss]: Missing.md",
  },
  {
    name: "an indented target definition",
    body: "[Label][ref]\n\n\t[ref]: Target.md",
    excerpts: ["[Label][ref]", "[ref]: Target.md"],
    cleaned: "Label\n\n\t",
  },
  {
    name: "an indented prose reference",
    body: "    [Label][ref]\n\n[ref]: Target.md",
    excerpts: ["[Label][ref]", "[ref]: Target.md"],
    cleaned: "    Label\n\n",
  },
  {
    name: "an indented inline link and reference",
    body: "    [Inline](Target.md) [Label][ref]\n\n[ref]: Target.md",
    excerpts: ["[Inline](Target.md)", "[Label][ref]", "[ref]: Target.md"],
    cleaned: "    Inline Label\n\n",
  },
  {
    name: "an indented first definition followed by a shadowed definition",
    body: "[Label][ref]\n\n    [ref]: Other.md\n[ref]: Target.md",
    excerpts: ["[ref]: Target.md"],
    cleaned: "[Label][ref]\n\n    [ref]: Other.md\n",
  },
])("respects marked bindings with $name", ({ body, excerpts, cleaned }) => {
  const source = `${pfmMarker}\n${body}`;

  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Other.md": "Other",
    "Source.md": source,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(excerpts);
    expect(applyCleanup(source, rewrites[0].changes)).toBe(`${pfmMarker}\n${cleaned}`);
  });
});

test("retains nested PFM emphasis and unrelated link destinations", () => {
  const source = pfmMarker + "\n[Other](/prep\\-vibe-unlink-label-0-) *[**word**](Target.md)*";
  const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(source, rewrites[0].changes)).toBe(
      source.replace("[**word**](Target.md)", "**word**"),
    );
  });
});

test("preserves live references after protected inline comments", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": '<!-- private --> [Target](Target.md)\n\n<NoteEmbed destination="Target.md" />',
  });

  const result = planNoteDeletion(campaign, target, sources);
  expect(Result.isSuccess(result) && result.value.occurrences.map(({ kind }) => kind)).toEqual([
    "inline-link",
    "embed",
  ]);
});

test("removes an unused definition when its raw destination is the target", () => {
  const { campaign, sources, target } = fixture({
    "A&amp;.md": "Literal entity",
    "A&.md": "Decoded entity",
    "Source.md": "[label]: A&amp;.md",
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(["[label]: A&amp;.md"]);
    expect(applyCleanup(sources[2].markdownLf, rewrites[0].changes)).toBe("");
  });
});

test("cleans up Unicode labels without changing authored formatting", async () => {
  const label = fc.string({ unit: fc.constantFrom("a", "🛰", "船", "e\u0301"), minLength: 1 });

  await Promise.resolve(
    fc.assert(
      fc.property(fc.array(label, { minLength: 1 }), fc.array(label), (visible, hidden) => {
        const live = visible.map((text) => `[**${text}**](Target.md#spot)`);

        const comments = [...visible, ...hidden].map(
          (text) => `<!-- [**${text}**](Target.md#spot) -->`,
        );

        const { campaign, sources, target } = fixture({
          "Target.md": "Target",
          "Source.md": [...comments, ...live].join("\n\n"),
        });

        const plan = planNoteDeletion(campaign, target, sources);

        expect(plan).toBeSuccess(({ occurrences, rewrites }) => {
          expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(live);
          const [{ changes }] = rewrites;

          expect(
            changes.every((edit, index) => !index || changes[index - 1].toUtf16 <= edit.fromUtf16),
          ).toBe(true);
          expect(applyCleanup(sources[1].markdownLf, changes)).toEqual(
            [...comments, ...visible.map((text) => `**${text}**`)].join("\n\n"),
          );
        });
      }),
    ),
  );
});
