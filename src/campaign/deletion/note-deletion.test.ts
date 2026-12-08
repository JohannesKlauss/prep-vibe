import { Result } from "@praha/byethrow";
import MarkdownIt from "markdown-it";
import { render_html } from "mdsvex/runtime";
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
import { planDeletionCommit, planNoteDeletion } from "./note-deletion";
import { commitNoteDeletion, prepareDeletion, type DeletionHost } from "./delete-note";
import { deletionId } from "./note-deletion-contract";
import { notePropertiesFromSnapshot } from "../notes/note-properties";
import { pfmMarker } from "../../authoring/pfm/note-protection";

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
    { source: "Notes/Source.md", kind: "link", excerpt: "[Full][dest]" },
    { source: "Notes/Source.md", kind: "link", excerpt: "[dest][]" },
    { source: "Notes/Source.md", kind: "link", excerpt: "[dest]" },
    {
      source: "Notes/Source.md",
      kind: "reference-definition",
      excerpt: '[dest]: <../Locations/Target.md> "title"',
    },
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

test("removes only the authored link markup across formatted labels and literal neighbors", async () => {
  const { campaign, target, sources } = fixture({
    "Target Note.md": "# Target",
    "Source.md":
      "# Intro\n\n[**First**](Target%20Note.md#heading) [brack[et]](Target%20Note.md)\n\n" +
      "`[Literal](Target%20Note.md)` [Other](Other.md)",
    "Other.md": "[Another](Target%20Note.md)",
  });

  const deleteNote = vi.fn<ReturnType<DeletionHost["workspace"]>["deleteNote"]>();

  const host: DeletionHost = {
    campaign: () => campaign,
    workspace: () => ({
      deletionCatalog: async () => Result.succeed(sources.map(({ path }) => path)),
      readNote: async (_handle, path) =>
        Result.succeed(sources.find((source) => source.path === path)!),
      deleteNote,
    }),
    draftsToSettle: () => [],
    canSettle: () => true,
    pendingSource: () => undefined,
  };

  const reviewed = await prepareDeletion(host, campaign, target);

  if (Result.isFailure(reviewed) || !reviewed.value.approval) {
    throw new Error("Expected inline backlinks to be approved for cleanup");
  }

  expect(reviewed.value.occurrences.map(({ excerpt }) => excerpt)).toEqual([
    "[**First**](Target%20Note.md#heading)",
    "[brack[et]](Target%20Note.md)",
    "[Another](Target%20Note.md)",
  ]);
  deleteNote.mockResolvedValue(Result.fail({ kind: "write-failed", message: "Injected failure" }));
  await commitNoteDeletion(host, reviewed.value.approval);
  const request = deleteNote.mock.calls[0][0];

  const after = request.rewrites.map(({ base, changes }) =>
    applyCleanup(sources.find(({ path }) => path === base.path)!.markdownLf, changes),
  );

  expect(after).toEqual([
    "# Intro\n\n**First** brack[et]\n\n`[Literal](Target%20Note.md)` [Other](Other.md)",
    "Another",
  ]);
});

function applyCleanup(markdownLf: string, changes: readonly RangeEdit[]) {
  let actual = markdownLf;

  for (const { fromUtf16, toUtf16, insertLf } of [...changes].reverse()) {
    actual = actual.slice(0, fromUtf16) + insertLf + actual.slice(toUtf16);
  }

  return actual;
}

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

test.each([
  ["[---](Target.md)", "\\---"],
  ["[----](Target.md)", "\\----"],
  ["A paragraph\n[==](Target.md)", "A paragraph\n\\=="],
  ["[# **Heading-like label**](Target.md)", "\\# **Heading-like label**"],
  ["prefix [*](Target.md)literal*", "prefix \\*literal*"],
])("preserves literal punctuation in %s", (source, expected) => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": source,
  });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(applyCleanup(source, rewrites[0].changes)).toBe(expected);
  });
});

function unlinkMarkdown(source: string) {
  const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });
  let rewritten = "";

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ rewrites }) => {
    expect(rewrites.length).toBe(1);
    rewritten = applyCleanup(source, rewrites[0].changes);
  });

  return rewritten;
}

test.each([
  ["word[_italics_](Target.md)word", "<p>word<em>italics</em>word</p>"],
  ["[[]](Target.md)(Else.md)", "<p>[](Else.md)</p>"],
  ["[    content](Target.md)", "<p>    content</p>"],
  ["[_one_](Target.md)[_two_](Target.md)", "<p><em>one</em><em>two</em></p>"],
  ["[~sub~](Target.md)", "<p><sub>sub</sub></p>"],
  ["[~one~](Target.md)[~two~](Target.md)", "<p><sub>one</sub><sub>two</sub></p>"],
])("preserves the combined rendered context of %s", (source, expected) => {
  const markdown = unlinkMarkdown(pfmMarker + "\n" + source);

  expect(render_html(markdown).replace(pfmMarker, "").trim().replaceAll("&#32;", " ")).toBe(
    expected,
  );
});

test("preserves adjacent formatted labels between surrounding words", () => {
  const word = fc.string({ unit: fc.constantFrom("a", "Ω", "船", "🚀"), minLength: 1 });
  const delimiter = fc.constantFrom("_", "*", "~", "~~", "^");

  fc.assert(
    fc.property(
      word,
      word,
      word,
      word,
      delimiter,
      delimiter,
      (before, left, right, after, a, b) => {
        const source = `${pfmMarker}\n${before}[${a}${left}${a}](Target.md)[${b}${right}${b}](Target.md)${after}`;
        const expected = render_html(source).replace(/<a href="Target\.md">|<\/a>/g, "");

        expect(render_html(unlinkMarkdown(source))).toBe(expected);
      },
    ),
  );
});

test("keeps ordinary Markdown labels portable where they touch other words or formatting", () => {
  const markdown = new MarkdownIt();
  const word = fc.string({ unit: fc.constantFrom("a", "Ω", "船"), minLength: 1 });
  const delimiter = fc.constantFrom("_", "*", "__", "**", "~~");

  fc.assert(
    fc.property(
      word,
      word,
      word,
      word,
      delimiter,
      delimiter,
      (before, left, right, after, a, b) => {
        const source = `${before}[${a}${left}${a}](Target.md)[${b}${right}${b}](Target.md)${after}`;
        const expected = markdown.render(source).replace(/<a href="Target\.md">|<\/a>/g, "");
        const merged = /<\/(em|strong|s)><\1>/g;

        expect(markdown.render(unlinkMarkdown(source)).replace(merged, "")).toBe(
          expected.replace(merged, ""),
        );
      },
    ),
  );
});

test("keeps leading emphasis portable when only part of the link label is formatted", () => {
  const source = "left[_styled_ label](Target.md)right";

  expect(new MarkdownIt().render(unlinkMarkdown(source))).toBe(
    "<p>left<em>styled</em> labelright</p>\n",
  );
});

test.each([
  "[!](Target.md)[alt](Elsewhere.md)",
  "[&](Target.md)amp;",
  "one [x  ](Target.md)\nnext",
  "*a*[*b*](Target.md)",
  "x[_a_ _b_](Target.md)y",
  "[***one***](Target.md)[***two***](Target.md)",
  "[_one_](Target.md)[__two__](Target.md)",
])("preserves ordinary Markdown and neighboring syntax in %s", (source) => {
  const markdown = new MarkdownIt();

  const visible = (text: string) =>
    text.replace(/<a href="Target\.md">([\s\S]*?)<\/a>/g, "$1").replaceAll("&#32;", " ");

  const normalize = (text: string) => {
    let markup = visible(text);
    const adjacent = /<\/(em|strong|s)><\1>/g;

    while (adjacent.test(markup)) markup = markup.replace(adjacent, "");

    return markup;
  };

  expect(normalize(markdown.render(unlinkMarkdown(source)))).toBe(
    normalize(markdown.render(source)),
  );
});

test("requires manual removal when unwrapping would join a linked code span with unrelated code", () => {
  const source = pfmMarker + "\n`before`[`inside`](Target.md)";
  const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences).toEqual([
      { source: "Source.md", kind: "format-sensitive-link", excerpt: "[`inside`](Target.md)" },
    ]);
    expect(rewrites).toEqual([]);
  });
});

test("requires manual removal when a delimiter interaction changes the rendered label", () => {
  const source = "*before*[*inside*](Target.md)after";
  const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });

  expect(planNoteDeletion(campaign, target, sources)).toBeSuccess(({ occurrences, rewrites }) => {
    expect(occurrences).toEqual([
      { source: "Source.md", kind: "format-sensitive-link", excerpt: "[*inside*](Target.md)" },
    ]);
    expect(rewrites).toEqual([]);
  });
});

test.each(["markdown", "line endings", "revision"])(
  "rejects a correlated native deletion receipt with unexpected %s",
  async (mismatch) => {
    const { campaign, target, sources } = fixture({
      "Target.md": "Target",
      "Source.md": "Before\n\n[Target](Target.md)",
    });

    const [targetSource, source] = sources;

    const host: DeletionHost = {
      campaign: () => campaign,
      workspace: () => ({
        deletionCatalog: async () => Result.succeed([target, source.path]),
        readNote: async (_handle, path) => Result.succeed(path === target ? targetSource : source),
        deleteNote: async ({ rewrites }) =>
          Result.succeed({
            target,
            deletionId: v.parse(deletionId, "f09d576e-ef81-4459-a824-28f148109ce4"),
            rewrites: [
              {
                changes: rewrites[0].changes,
                snapshot: {
                  path: source.path,
                  revision:
                    mismatch === "revision" ? source.revision : v.parse(revision, "b".repeat(64)),
                  markdownLf:
                    mismatch === "markdown" ? "Unrelated\n\nContents" : "Before\n\nTarget",
                  lineEndings: mismatch === "line endings" ? ["cr", "lf"] : ["lf", "lf"],
                },
              },
            ],
          }),
      }),
      draftsToSettle: () => [],
      canSettle: () => true,
      pendingSource: () => undefined,
    };

    const reviewed = await prepareDeletion(host, campaign, target);

    if (Result.isFailure(reviewed) || !reviewed.value.approval) {
      throw new Error("Expected inline backlinks to be approved for cleanup");
    }

    expect(await commitNoteDeletion(host, reviewed.value.approval)).toBeFailure((error) =>
      expect(error).toMatchObject({ kind: "recovery-incomplete", paths: [target, source.path] }),
    );
  },
);

test("uses standard Markdown destinations for nested definitions and tolerates unresolved labels", () => {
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
      "[ref]: Another.md",
    ].join("\n"),
  });

  const result = planNoteDeletion(campaign, target, sources);
  expect(
    Result.isSuccess(result) && result.value.occurrences.map(({ excerpt }) => excerpt),
  ).toEqual([
    "[Reference][ref]",
    "[Shortcut]",
    "[ref]:\n> ./Target&#46;md",
    "[Shortcut]: Target.md",
  ]);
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

test.each(["A&amp;.md", "A&.md"])("protects the PFM and CommonMark destinations for %s", (path) => {
  const { campaign, sources } = fixture({
    "A&amp;.md": "Literal entity",
    "A&.md": "Decoded entity",
    "Source.md": "[Inline](A&amp;.md) [Reference][label]\n\n[label]: A&amp;.md",
  });

  const result = planNoteDeletion(campaign, v.parse(notePath, path), sources);

  expect(
    Result.isSuccess(result) && result.value.occurrences.map(({ excerpt }) => excerpt),
  ).toEqual(["[Inline](A&amp;.md)", "[Reference][label]", "[label]: A&amp;.md"]);
  expect(Result.isSuccess(result) && result.value.rewrites).toEqual([]);
});

test("cleans up Unicode labels without losing their formatting or literal heading marker", async () => {
  const label = fc.string({ unit: fc.constantFrom("a", "🛰", "船", "e\u0301"), minLength: 1 });

  await Promise.resolve(
    fc.assert(
      fc.property(fc.array(label, { minLength: 1 }), fc.array(label), (visible, hidden) => {
        const live = visible.map((text) => `[# **${text}**](Target.md#spot)`);

        const comments = [...visible, ...hidden].map(
          (text) => `<!-- [# **${text}**](Target.md#spot) -->`,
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
            [...comments, ...visible.map((text) => `\\# **${text}**`)].join("\n\n"),
          );
        });
      }),
    ),
  );
});

test("requires every approved source to keep its text and revision before deleting", () => {
  const { sources, target } = fixture({ "Target.md": "Target", "Source.md": "Before" });
  const preview = { target, rewrites: [] };
  fc.assert(
    fc.property(
      fc.oneof(fc.constant(sources[1].markdownLf), fc.string()),
      fc.boolean(),
      (markdownLf, keepRevision) => {
        const current = [
          {
            ...sources[1],
            markdownLf,
            revision: keepRevision ? sources[1].revision : v.parse(revision, "b".repeat(64)),
          },
          sources[0],
        ];

        const plan = planDeletionCommit(preview, sources, current);

        if (keepRevision && markdownLf === sources[1].markdownLf) {
          expect(plan).toBeSuccess(({ observed }) =>
            expect(observed.map(({ path }) => path)).toEqual(current.map(({ path }) => path)),
          );
        } else {
          expect(plan).toBeFailure((error) =>
            expect(error).toMatchObject({ kind: "stale-preview", paths: [sources[1].path] }),
          );
        }
      },
    ),
  );
});

test("rejects added, removed or repeated sources at commit", () => {
  const { sources, target } = fixture({ "Target.md": "Target", "A.md": "A", "B.md": "B" });
  const [first, second, third] = sources;
  const approved = [first, second];

  for (const current of [[...approved, third], [first], [...approved, second]]) {
    expect(planDeletionCommit({ target, rewrites: [] }, approved, current)).toBeFailure((error) =>
      expect(error.kind).toBe("stale-preview"),
    );
  }
});

test("keeps the Trash untouched when another note changes after approving a deletion", async () => {
  const { campaign, target, sources } = fixture({ "Target.md": "Target", "Source.md": "Before" });
  const [original, source] = sources;
  let saved = source;
  const deleteNote = vi.fn<ReturnType<DeletionHost["workspace"]>["deleteNote"]>();

  const host: DeletionHost = {
    campaign: () => campaign,
    workspace: () => ({
      deletionCatalog: async () => Result.succeed(sources.map(({ path }) => path)),
      readNote: async (_handle, path) => Result.succeed(path === target ? original : saved),
      deleteNote,
    }),
    draftsToSettle: () => [],
    canSettle: () => true,
    pendingSource: () => undefined,
  };

  const reviewed = await prepareDeletion(host, campaign, target);

  if (Result.isFailure(reviewed) || !reviewed.value.approval) {
    throw new Error("Expected an unreferenced target");
  }

  saved = { ...source, markdownLf: "[Target](Target.md)" };
  expect(await commitNoteDeletion(host, reviewed.value.approval)).toBeFailure((error) =>
    expect(error).toMatchObject({ kind: "stale-preview", paths: [source.path] }),
  );
  expect(deleteNote).not.toHaveBeenCalled();
});
