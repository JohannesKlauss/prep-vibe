import { Result } from "@praha/byethrow";
import { parse_markdown_svelte } from "@mdsvex/parse";
import { Cursor } from "@mdsvex/parse/cursor";
import fc from "fast-check";
import { expect, test, vi } from "vite-plus/test";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  revision,
  workspaceHandle,
  type Campaign,
  type RangeEdit,
  type Snapshot,
} from "../../workspace/campaign-workspace";
import { planNoteDeletion } from "./note-deletion";
import { commitNoteDeletion, prepareDeletion, type DeletionHost } from "./delete-note";
import { deletionId } from "./note-deletion-contract";
import { notePropertiesFromSnapshot } from "../notes/note-properties";
import { pfmMarker } from "../../authoring/pfm/note-protection";
import { projectPfm } from "../../authoring/pfm/pfm";
import { walk } from "../../authoring/pfm/pfm-tree";
import { prepareNote } from "../../authoring/import/note-import";

function fixture(files: Record<string, string>) {
  const sources: Snapshot[] = Object.entries(files).map(([path, markdownLf]) => ({
    path: v.parse(notePath, path),
    revision: v.parse(revision, "a".repeat(64)),
    markdownLf,
    lineEndings: markdownLf
      .split("\n")
      .slice(1)
      .map(() => "lf"),
  }));

  const campaign: Campaign = {
    workspace: v.parse(workspaceHandle, "dc4b7870-49d5-40c6-ad36-f38bd7569855"),
    notes: sources.map((source) => ({
      path: source.path,
      title: "Same title",
      properties: notePropertiesFromSnapshot(source),
    })),
    createDirectories: defaultCreateDirectories,
  };

  return { campaign, sources, target: sources[0].path };
}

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
      '::NoteEmbed[Summary](destination="../Locations/Target.md")',
      "",
      '::NpcStatBlock[Card](note="../Locations/Target.md")',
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
    { source: "Notes/Source.md", kind: "link", excerpt: "[dest]" },
    {
      source: "Notes/Source.md",
      kind: "embed",
      excerpt: '::NoteEmbed[Summary](destination="../Locations/Target.md")',
    },
    {
      source: "Notes/Source.md",
      kind: "embed",
      excerpt: '::NpcStatBlock[Card](note="../Locations/Target.md")',
    },
    { source: "Rooms/Source.md", kind: "room-parent", excerpt: "parent: ../Locations/Target.md" },
  ]);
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

test.each([
  { name: "Trash fails", trashFails: true, calls: [], cleaned: [], remaining: undefined },
  {
    name: "cleanup fails",
    calls: ["Source.md", "Other.md"],
    cleaned: ["**First** Archive\n\n"],
    remaining: ["Other.md", "Last.md"],
  },
  {
    name: "cleanup succeeds",
    calls: ["Source.md", "Other.md", "Last.md"],
    cleaned: ["**First** Archive\n\n", "Another", "Last"],
    remaining: undefined,
  },
])(
  "deletes before saving backlink cleanup when $name",
  async ({ trashFails, calls, cleaned, remaining }) => {
    const { campaign, target, sources } = fixture({
      "Target Note.md": "# Target",
      "Source.md":
        "[**First**][log] [Archive](Target%20Note.md)\n\n[log]: Target%20Note.md#heading",
      "Other.md": "[Another](Target%20Note.md)",
      "Last.md": "[Last](Target%20Note.md)",
    });

    const receipt = {
      target,
      deletionId: v.parse(deletionId, "f09d576e-ef81-4459-a824-28f148109ce4"),
      rewrites: [] as const,
    };

    const fault = { kind: "write-failed", message: "Couldn’t write the note." } as const;

    const deleteNote = vi.fn<ReturnType<DeletionHost["workspace"]>["deleteNote"]>(async () =>
      trashFails ? Result.fail(fault) : Result.succeed(receipt),
    );

    const saveDraft = vi.fn<ReturnType<DeletionHost["workspace"]>["saveDraft"]>(async ({ path }) =>
      remaining?.includes(path)
        ? Result.fail(fault)
        : Result.succeed({ revision: v.parse(revision, "b".repeat(64)) }),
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
      expect(result).toBeFailure((error) => expect(error).toEqual(fault));
    } else {
      expect(deleteNote).toHaveBeenCalledBefore(saveDraft);
      expect(saveDraft.mock.calls.map(([request]) => request.path)).toEqual(calls);
      expect(result).toBeSuccess(({ receipt: deleted, rewrites, cleanupFailure }) => {
        expect(deleted).toEqual(receipt);
        expect(rewrites.map(({ snapshot }) => snapshot.markdownLf)).toEqual(cleaned);
        expect(cleanupFailure?.paths).toEqual(remaining);
      });
    }
  },
);

function applyCleanup(markdownLf: string, changes: readonly RangeEdit[]) {
  let actual = markdownLf;

  for (const { fromUtf16, toUtf16, insertLf } of [...changes].reverse()) {
    actual = actual.slice(0, fromUtf16) + insertLf + actual.slice(toUtf16);
  }

  return actual;
}

test("cleans up full and collapsed references while preserving surviving bindings", async () => {
  const label = fc.string({ unit: fc.constantFrom("a", "🛰", "船", "e\u0301"), minLength: 1 });

  await Promise.resolve(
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
    ),
  );
});

test("cleans up links inside image alt text at their authored positions", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": "Log entry: rain and high tide. ![Alt [Inner](Target.md)](photo.png)",
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(["[Inner](Target.md)"]);
    expect(applyCleanup(sources[1].markdownLf, rewrites[0].changes)).toBe(
      "Log entry: rain and high tide. ![Alt Inner](photo.png)",
    );
  });
});

test("keeps a definition that binds a surviving shortcut inside an image label", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Other.md": "Other",
    "Source.md": "![Caption [Archive]](map.png)\n\n[archive]: Target.md\n[ARCHIVE]: Other.md",
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences).toEqual([{ source: "Source.md", kind: "link", excerpt: "[Archive]" }]);
    expect(rewrites).toEqual([]);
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
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["North.md", "South.md"] }),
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

test("keeps a reference that Obsidian import binds to another note after decoding its destination", () => {
  const { campaign, sources, target } = fixture({
    "A&amp;.md": "Literal",
    "A&.md": "Decoded",
    "Source.md": "[Label][log]\n\n[log]: A&amp;.md",
  });

  expect(prepareNote(sources[2], "obsidian")).toBeSuccess(({ snapshot }) => {
    const projection = projectPfm(snapshot.markdownLf, { campaign, path: snapshot.path });

    expect(projection.projection.inline).toEqual([
      expect.objectContaining({ target: expect.objectContaining({ path: "A&.md" }) }),
    ]);
  });
  expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Source.md"] }),
  );
});

test("keeps an unmarked reference bound to a web destination when another label folds the same way", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": "[Keep me][ss]\n\n[ß]: Target.md\n[ss]: https://example.com",
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences).toEqual([]);
    expect(rewrites).toEqual([]);
  });
});

test.each(["[Keep me][ss]\n\n[ß]: Target.md", "[x][ss]\n\n<div>\n[ß]: Target.md"])(
  "leaves unbound raw link markup and its source bytes as authored in %j",
  (source) => {
    const { campaign, sources, target } = fixture({
      "Target.md": "Target",
      "Source.md": source,
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences).toEqual([]);
      expect(rewrites).toEqual([]);
    });
  },
);

test.each([
  {
    label: "a reader-only link to the target",
    body: "[Read me][r%%hidden%%ef]\n\n[ref]: Target.md",
    readerTarget: "Target.md",
  },
  {
    label: "a reader link to a different note",
    body: "[Keep me][ref]\n\n[r%%hidden%%ef]: Other.md\n[ref]: Target.md",
    readerTarget: "Other.md",
  },
  {
    label: "a live reader link inside a CommonMark tilde fence",
    body: "~~~md\n\n[Literal][ref]\n\n[ref]: Target.md\n\n~~~",
    readerTarget: "Target.md",
  },
])("reports an unsafe reference for $label", ({ body, readerTarget }) => {
  const source = `${pfmMarker}\n${body}`;

  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Other.md": "Other",
    "Source.md": source,
  });

  const context = { campaign, path: sources[2].path };
  const reading = projectPfm(source, context).read();

  if (reading.kind !== "pfm") throw new Error("Expected the note to have a PFM reader projection.");

  expect(projectPfm(reading.safeSource, context).projection.inline).toEqual([
    expect.objectContaining({
      kind: "link",
      target: expect.objectContaining({ kind: "campaign-note", path: readerTarget }),
    }),
  ]);
  expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Source.md"] }),
  );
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
  { syntax: "a thematic break", source: "[----][ref]\n\n[ref]: Target.md" },
  { syntax: "PFM subscript", source: "[~word][ref]~\n\n[ref]: Target.md" },
  { syntax: "an Obsidian code fence", source: "[~][ref]~~\ninside\n\n[ref]: Target.md" },
])(
  "keeps Delete unavailable when an unmarked reference label would become $syntax",
  ({ source }) => {
    const { campaign, sources, target } = fixture({
      "Target.md": "Target",
      "Source.md": source,
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
      expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Source.md"] }),
    );
  },
);

test("keeps Delete unavailable for an unmarked indented use with a live PFM binding", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": "    [Label][ref]\n\n[ref]: Target.md",
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Source.md"] }),
  );
});

test.each([
  {
    name: "a bracketed label creates a callout",
    authored: "[[!NOTE][ref]]",
    label: "[!NOTE]",
    importBefore: "\n> Body",
    importAfter: "\n:::note\nBody\n:::",
  },
  {
    name: "an escaped bracketed label creates a callout",
    authored: "[\\[!NOTE\\]][ref]",
    label: "\\[!NOTE\\]",
    importBefore: "\n> Body",
    importAfter: "\n:::note\nBody\n:::",
  },
  {
    name: "a callout label moves from body to title",
    authored: "[!NOTE] [Label][ref]",
    label: "[!NOTE] Label",
    importBefore: "\n:::note\n[Label][ref]\n\nBody\n:::",
    importAfter: "\n:::note[Label]\nBody\n:::",
  },
])(
  "blocks cleanup when $name in Obsidian import",
  ({ authored, label, importBefore, importAfter }) => {
    const definition = "\n\n[ref]: Target.md";
    const source = `> ${authored}\n> Body${definition}`;

    const { campaign, sources, target } = fixture({
      "Target.md": "Target",
      "Source.md": source,
    });

    expect(prepareNote(sources[1], "obsidian")).toBeSuccess(({ snapshot }) => {
      expect(snapshot.markdownLf).toContain(importBefore);
    });

    const hypotheticalCleanup = { ...sources[1], markdownLf: `> ${label}\n> Body${definition}` };

    expect(prepareNote(hypotheticalCleanup, "obsidian")).toBeSuccess(({ snapshot }) => {
      expect(snapshot.markdownLf).toContain(importAfter);
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
      expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Source.md"] }),
    );
  },
);

test.each([
  {
    name: "unwrapping changes a neighboring URL destination",
    authored: "https://example.com/[path][ref]",
    cleaned: "https://example.com/path",
    definition: "\n\n[ref]: Target.md",
    importBefore: "<https://example.com/[path>",
    importAfter: "<https://example.com/path>",
  },
  {
    name: "unwrapping turns a URL label into a live link",
    authored: "[https://example.com][ref]",
    cleaned: "https://example.com",
    definition: "\n\n[ref]: Target.md",
    importBefore: "[https://example.com][ref]",
    importAfter: "<https://example.com>",
  },
  {
    name: "unwrapping turns an email label into a live link",
    authored: "[someone@example.com][ref]",
    cleaned: "someone@example.com",
    definition: "\n\n[ref]: Target.md",
    importBefore: "[someone@example.com][ref]",
    importAfter: "[someone@example.com](mailto:someone@example.com)",
  },
  {
    name: "unwrapping removes literal brackets",
    authored: "[Nice][ref]",
    cleaned: "Nice",
    definition: "\n\n:::Callout[Heads up]\n[ref]: Target.md\n\nStay alert.\n:::",
    importBefore: "\\[Nice\\]\\[ref\\]",
    importAfter: "\nNice\n",
  },
  {
    name: "an outer inline link and nested reference change literal text",
    authored: "[Outer ![alt [Inner][ref]](map.png)](Target.md)",
    cleaned: "Outer ![alt Inner](map.png)",
    definition: "\n\n[ref]: Target.md",
    importBefore: "\\[Outer ![alt Inner](map.png)\\](Target.md)",
    importAfter: "\nOuter ![alt Inner](map.png)\n",
  },
  {
    name: "nested references change literal text",
    authored: "[Outer ![alt [Inner][ref]](map.png)][ref]",
    cleaned: "Outer ![alt Inner](map.png)",
    definition: "\n\n[ref]: Target.md",
    importBefore: "\\[Outer ![alt Inner](map.png)\\][ref][]",
    importAfter: "\nOuter ![alt Inner](map.png)\n",
  },
])(
  "blocks cleanup when $name in Obsidian import",
  ({ authored, cleaned, definition, importBefore, importAfter }) => {
    const { campaign, sources, target } = fixture({
      "Target.md": "Target",
      "Source.md": authored + definition,
    });

    expect(prepareNote(sources[1], "obsidian")).toBeSuccess(({ snapshot }) => {
      expect(snapshot.markdownLf).toContain(importBefore);
    });
    expect(
      prepareNote({ ...sources[1], markdownLf: cleaned + definition }, "obsidian"),
    ).toBeSuccess(({ snapshot }) => expect(snapshot.markdownLf).toContain(importAfter));

    expect(planNoteDeletion(campaign, target, sources)).toBeFailure((error) =>
      expect(error).toMatchObject({ kind: "unsafe-reference", paths: ["Source.md"] }),
    );
  },
);

test.each([
  {
    name: "ordinary quote",
    source: "> [Archive][ref]\n> body\n\n> [!NOTE]\n> stable\n\n[ref]: Target.md",
    cleaned: "> Archive\n> body\n\n> [!NOTE]\n> stable\n\n",
  },
  {
    name: "callout body",
    source: "> [!NOTE]\n> [Archive][ref]\n\n[ref]: Target.md",
    cleaned: "> [!NOTE]\n> Archive\n\n",
  },
  {
    name: "callout body with a hidden definition",
    source: [
      "> [!NOTE]",
      "> [Archive][ref]",
      ">",
      "> [ref]: Target.md",
      ">",
      "> Body",
      "",
      "[Other][o]",
      "",
      "[o]: Other.md",
    ].join("\n"),
    cleaned: "> [!NOTE]\n> Archive\n>\n> \n>\n> Body\n\n[Other][o]\n\n[o]: Other.md",
  },
])("preserves the Obsidian import structure for $name", ({ source, cleaned }) => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": source,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([
      "[Archive][ref]",
      "[ref]: Target.md",
    ]);
    expect(applyCleanup(source, rewrites[0].changes)).toBe(cleaned);
  });
});

test("keeps the format choice when an empty backlink precedes a dormant marker", () => {
  const backlink = "[](Target.md)";
  const body = `\n\n${pfmMarker}\n\n[[Other]]\n\n[ref]: Target.md`;

  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": backlink + body,
    "Other.md": "Other",
  });

  expect(prepareNote(sources[1], "obsidian")).toBeSuccess(({ preparation }) => {
    expect(preparation).toBeDefined();
  });
  expect(prepareNote({ ...sources[1], markdownLf: body }, "obsidian")).toBeSuccess(
    ({ preparation }) => expect(preparation).toBeUndefined(),
  );
  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences).toEqual([
      { source: "Source.md", kind: "format-sensitive-link", excerpt: backlink },
      { source: "Source.md", kind: "reference-definition", excerpt: "[ref]: Target.md" },
    ]);
    expect(applyCleanup(sources[1].markdownLf, rewrites[0].changes)).toBe(
      backlink + body.replace("[ref]: Target.md", ""),
    );
  });
});

test.each(["", `${pfmMarker}\n`])(
  "composes a reference rewrite with a nested bracket inline label after header %j",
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
        { kind: "inline-link", excerpt: inline },
        { kind: "reference-link", excerpt: reference },
        { kind: "reference-definition", excerpt: "[ref]: Target.md" },
      ]);
      expect(applyCleanup(source, rewrites[0].changes)).toBe(`${header}brack[et] Archive\n\n`);
    });
  },
);

test.each(["Target.md", "Other.md"])(
  "rewrites an outer PFM inline backlink with inner destination %s",
  (innerTarget) => {
    const header = `${pfmMarker}\n`;
    const inner = "[Inner][other]";
    const innerDefinition = `[other]: ${innerTarget}`;
    const outer = `[Outer ![alt ${inner}](map.png)](Target.md)`;
    const source = `${header}${outer}\n\n${innerDefinition}`;

    const { campaign, sources, target } = fixture({
      "Target.md": "Target",
      "Other.md": "Other",
      "Source.md": source,
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      const shared = innerTarget === target;
      expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(
        shared ? [outer, inner, innerDefinition] : [outer],
      );
      expect(applyCleanup(source, rewrites[0].changes)).toBe(
        shared
          ? `${header}Outer ![alt Inner](map.png)\n\n`
          : `${header}Outer ![alt ${inner}](map.png)\n\n${innerDefinition}`,
      );
    });
  },
);

test("rewrites an unmarked outer inline backlink when its nested reference survives", () => {
  const outer = "[Outer ![alt [Inner][other]](map.png)](Target.md)";
  const definition = "[other]: Other.md";
  const source = `${outer}\n\n${definition}`;

  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": source,
    "Other.md": "Other",
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([outer]);
    expect(applyCleanup(source, rewrites[0].changes)).toBe(
      `Outer ![alt [Inner][other]](map.png)\n\n${definition}`,
    );
  });
});

test.each([
  {
    name: "unmarked duplicate keys",
    header: "",
    image: "![alt][ss]",
    definitions: "[ß]: Other.md\n[ss]: Target.md",
  },
  {
    name: "unmarked displayed PFM key",
    header: "",
    image: "![alt][s%%hidden%%s]",
    definitions: "[s s]: Other.md\n[ß]: Other.md\n[ss]: Target.md",
  },
  {
    name: "concealed raw label",
    header: `${pfmMarker}\n`,
    image: "![alt][s%%hidden%%s]",
    definitions: "[s s]: Target.md\n[ss]: Other.md",
  },
  {
    name: "concealed displayed label",
    header: `${pfmMarker}\n`,
    image: "![alt][s%%hidden%%s]",
    definitions: "[s s]: Other.md\n[ss]: Target.md",
  },
])("preserves image reference bindings with $name", ({ header, image, definitions }) => {
  const source = `${header}[Clean up][gone] and ${image}\n\n${definitions}\n[gone]: Target.md`;

  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Other.md": "Other",
    "Source.md": source,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([
      "[Clean up][gone]",
      "[gone]: Target.md",
    ]);
    expect(applyCleanup(source, rewrites[0].changes)).toBe(
      `${header}Clean up and ${image}\n\n${definitions}\n`,
    );
  });
});

test("unwraps nested PFM references with disjoint delimiters", () => {
  const outer = "[Outer ![alt [Inner][ref]](map.png)][ref]";
  const header = `${pfmMarker}\n`;
  const source = `${header}${outer}\n\n[ref]: Target.md`;

  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": source,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([
      outer,
      "[Inner][ref]",
      "[ref]: Target.md",
    ]);
    expect(applyCleanup(source, rewrites[0].changes)).toBe(
      `${header}Outer ![alt Inner](map.png)\n\n`,
    );
  });
});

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

test.each([
  {
    name: "inline link",
    use: "[Guide](Target.md)",
    definition: "",
  },
  {
    name: "full reference",
    use: "[Guide][log]",
    definition: "\n[log]: Target.md",
  },
])(
  "rewrites a marked $name inside an image label in a surviving reference",
  ({ use, definition }) => {
    const source = `${pfmMarker}\n[Chart ![Sketch ${use}](map.png)][keep]\n\n[keep]: Other.md${definition}`;

    const { campaign, sources, target } = fixture({
      "Target.md": "Target",
      "Other.md": "Other",
      "Source.md": source,
    });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(
        definition ? [use, definition.trim()] : [use],
      );
      const cleaned = `${pfmMarker}\n[Chart ![Sketch Guide](map.png)][keep]\n\n[keep]: Other.md`;
      expect(applyCleanup(source, rewrites[0].changes)).toBe(definition ? cleaned + "\n" : cleaned);
    });
  },
);

test("retains nested PFM emphasis and unrelated link destinations", () => {
  const source = pfmMarker + "\n[Other](/prep\\-vibe-unlink-label-0-) *[**word**](Target.md)*";
  const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(source, rewrites[0].changes)).toBe(
      source.replace("[**word**](Target.md)", "**word**"),
    );
  });
});

test.each([
  ["[----](Target.md)", "[----](Target.md)"],
  ["[&](Target.md)amp;", "[&](Target.md)"],
  [pfmMarker + "\n[_word_](Target.md)<!--x-->abc", "[_word_](Target.md)"],
  [pfmMarker + "\n`before`[`inside`](Target.md)", "[`inside`](Target.md)"],
  ["[Label](Target.md <!--comment-->)", "[Label](Target.md <!--comment-->)"],
  ["[Label](Target.md %% private %%)", "[Label](Target.md %% private %%)"],
])(
  "requests manual removal when unwrapping would change visible or protected text in %s",
  (source, excerpt) => {
    const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });

    expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences).toEqual([
        { source: "Source.md", kind: "format-sensitive-link", excerpt },
      ]);
      expect(rewrites).toEqual([]);
    });
  },
);

test.each([
  {
    name: "preserves unbound raw markup alongside a CommonMark-only definition",
    rawDefinition: "",
    excerpts: ["[Shortcut]"],
  },
  {
    name: "preserves the effective raw binding when it has a different destination",
    rawDefinition: "[ref]: Another.md",
    excerpts: ["[Shortcut]"],
  },
])("$name", ({ rawDefinition, excerpts }) => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": [
      "[Missing][undefined] [Reference][ref] [Shortcut]",
      "",
      "> [ref]:",
      "> ./Target&#46;md",
      "",
      "[Shortcut]: Target.md",
      "",
      rawDefinition,
    ].join("\n"),
  });

  const result = planNoteDeletion(campaign, target, sources);
  expect(
    Result.isSuccess(result) && result.value.occurrences.map(({ excerpt }) => excerpt),
  ).toEqual(excerpts);
});

test("preserves live references after protected inline comments", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md":
      '<!-- private --> [Target](Target.md)\n\n%% private %% ::NoteEmbed[Summary](destination="Target.md")',
  });

  const result = planNoteDeletion(campaign, target, sources);
  expect(Result.isSuccess(result) && result.value.occurrences.map(({ kind }) => kind)).toEqual([
    "inline-link",
    "embed",
  ]);
});

test("maps multiline links in quotes and lists back to authored excerpts", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": [
      "> See [first]( ",
      "> Target.md).",
      "",
      "> > - See [🗺️ nested](",
      "> >   Target.md) and [second](Target.md).",
      "",
      "> `[literal](",
      "> Target.md)`",
      "",
      "> ```md",
      "> [fenced](",
      "> Target.md)",
      "> ```",
    ].join("\n"),
  });

  const result = planNoteDeletion(campaign, target, sources);
  expect(
    Result.isSuccess(result) && result.value.occurrences.map(({ excerpt }) => excerpt),
  ).toEqual(["[first]( \n> Target.md)", "[🗺️ nested](\n> >   Target.md)", "[second](Target.md)"]);
});

test.each([
  {
    path: "A&amp;.md",
    excerpts: ["[Inline](A&amp;.md)", "[Reference][label]", "[label]: A&amp;.md"],
    cleaned: `${pfmMarker}\n[Inline](A&amp;.md) Reference\n\n`,
  },
  {
    path: "A&.md",
    excerpts: ["[Inline](A&amp;.md)"],
    cleaned: undefined,
  },
])(
  "preserves ambiguous inline destinations while planning raw references for $path",
  ({ path, excerpts, cleaned }) => {
    const { campaign, sources } = fixture({
      "A&amp;.md": "Literal entity",
      "A&.md": "Decoded entity",
      "Source.md": `${pfmMarker}\n[Inline](A&amp;.md) [Reference][label]\n\n[label]: A&amp;.md`,
    });

    const result = planNoteDeletion(campaign, v.parse(notePath, path), sources);

    expect(result).toBeSuccess(({ occurrences, rewrites }) => {
      expect(occurrences[0].kind).toBe("link");
      expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(excerpts);

      if (cleaned === undefined) {
        expect(rewrites).toEqual([]);

        return;
      }

      expect(applyCleanup(sources[2].markdownLf, rewrites[0].changes)).toBe(cleaned);
    });
  },
);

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

test("rechecks a definition when another duplicate becomes removable in PFM", () => {
  const source = [
    pfmMarker,
    "![a][a] ![d][d] [Archive][f]",
    "",
    "[a]: Target.md",
    "[a]: Target.md#section",
    "[a]: %%keep%% Target.md",
    "[d]: Target.md",
    "[f]: Target.md",
  ].join("\n");

  const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences.map(({ excerpt }) => excerpt)).toEqual([
      "[Archive][f]",
      "[a]: Target.md",
      "[a]: Target.md#section",
      "[f]: Target.md",
    ]);

    const updated = applyCleanup(source, rewrites[0].changes);
    expect(updated).toBe(
      `${pfmMarker}\n![a][a] ![d][d] Archive\n\n\n\n[a]: %%keep%% Target.md\n[d]: Target.md\n`,
    );

    const reading = projectPfm(updated, { campaign, path: sources[1].path }).read();

    if (reading.kind !== "pfm")
      throw new Error("Expected the note to have a PFM reader projection.");

    const parsed = parse_markdown_svelte(reading.safeSource);
    const images: unknown[] = [];

    walk(new Cursor(parsed.nodes, parsed.source), (kind, cursor) => {
      if (kind === "image") images.push(cursor.meta()?.src);

      return true;
    });

    expect(images).toEqual(["Target.md", "Target.md"]);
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
