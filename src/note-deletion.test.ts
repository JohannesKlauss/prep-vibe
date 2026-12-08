import { Result } from "@praha/byethrow";
import { expect, test } from "vite-plus/test";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  revision,
  workspaceHandle,
  type Campaign,
  type Snapshot,
} from "./campaign-workspace";
import { planNoteDeletion } from "./note-deletion";
import { planNoteRestoration } from "./note-restoration";
import { deletionId } from "./note-deletion-contract";
import { notePropertiesFromSnapshot } from "./note-properties";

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
      "Image: ![cat [label](../Locations/Target.md)](photo.png)",
      "> ![cat [label](../Locations/Target.md)](",
      "> photo.png)",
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
    { source: "Notes/Source.md", kind: "link", excerpt: "[First](../Locations/Target.md#spot)" },
    { source: "Notes/Source.md", kind: "link", excerpt: "[Second](../Locations/Target.md)" },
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
    "link",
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
  expect(Result.isSuccess(result) && result.value.rewrites.length).toBe(
    path === "A&amp;.md" ? 1 : 0,
  );
});

test("unwraps inline labels and keeps later reference forms blocked", () => {
  const { campaign, sources, target } = fixture({
    "A place.md": "Target",
    "Source.md": [
      "[_Quiet_ and *bold*](A%20place.md#spot) [see \\[map\\] and `code`](<A place.md>)",
      "",
      "[1. item](A%20place.md)",
      "",
      "[[map]](A%20place.md)",
      "",
      "> See [quoted",
      "> label](",
      "> A%20place.md).",
      "",
      "[Reference][where]",
      "",
      "[where]: A%20place.md",
    ].join("\n"),
  });

  const plan = planNoteDeletion(campaign, target, sources);
  expect(
    Result.isSuccess(plan) &&
      plan.value.rewrites.flatMap(({ changes }) => changes.map(({ insertLf }) => insertLf)),
  ).toEqual(["_Quiet_ and *bold*", "see \\[map\\] and `code`", "1\\. item", "quoted\n> label"]);
  expect(Result.isSuccess(plan) && plan.value.blockedSources).toEqual(["Source.md"]);
});

test("blocks restoration when a deleted paragraph and a surviving paragraph match", () => {
  const block = "Before ".repeat(12) + "Harbor" + " after".repeat(12) + "\n\n";
  const { sources, target } = fixture({ "Target.md": "Target", "Source.md": block + block });
  const snapshot = sources[1];
  const fromUtf16 = block.indexOf("Harbor");

  const receipt = {
    deletionId: v.parse(deletionId, "dc4b7870-49d5-40c6-ad36-f38bd7569855"),
    target,
    rewrites: [
      {
        snapshot,
        inverse: [
          { fromUtf16, toUtf16: fromUtf16 + 6, insertLf: "[Harbor](Target.md)", lineEndings: [] },
        ],
      },
    ],
  };

  const current: Snapshot = {
    ...snapshot,
    markdownLf: block,
    lineEndings: ["lf", "lf"],
    revision: v.parse(revision, "b".repeat(64)),
  };

  const result = planNoteRestoration(receipt, [current]);

  expect(Result.isFailure(result) && result.error).toMatchObject({
    kind: "restore-blocked",
    paths: ["Source.md"],
  });
});

test("preserves PFM subscript, superscript, and intraword strikethrough", () => {
  const { campaign, sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": "[H~2~O](Target.md) [E = mc^2^](Target.md) x[~~word~~](Target.md)y",
  });

  const result = planNoteDeletion(campaign, target, sources);

  expect(
    Result.isSuccess(result) && result.value.rewrites[0].changes.map(({ insertLf }) => insertLf),
  ).toEqual(["H~2~O", "E = mc^2^", "|~~word~~|"]);
});

test.each([
  {
    scenario: "a trailing paste",
    before: "",
    after: "A long unrelated passage. ".repeat(120),
    blocked: false,
  },
  {
    scenario: "pastes at both ends",
    before: "a".repeat(1_100) + "\n\n",
    after: "z".repeat(1_100),
    blocked: false,
  },
  { scenario: "a fenced code block", before: "```\n", after: "```\n", blocked: true },
  {
    scenario: "an edit without an inline link",
    before: "New writing.\n\n",
    after: "",
    blocked: false,
    insertLf: "Old Harbor",
  },
])(
  "checks restoration after $scenario",
  ({ before, after, blocked, insertLf = "[Harbor](Target.md)" }) => {
    const { sources, target } = fixture({
      "Target.md": "Target",
      "Source.md": "Meet at Harbor after sunset.\n\n",
    });

    const snapshot = sources[1];

    const receipt = {
      deletionId: v.parse(deletionId, "dc4b7870-49d5-40c6-ad36-f38bd7569855"),
      target,
      rewrites: [
        {
          snapshot,
          inverse: [{ fromUtf16: 8, toUtf16: 14, insertLf, lineEndings: [] }],
        },
      ],
    };

    const markdownLf = before + snapshot.markdownLf + after;

    const current: Snapshot = {
      ...snapshot,
      markdownLf,
      lineEndings: Array.from(markdownLf.matchAll(/\n/g), () => "lf"),
      revision: v.parse(revision, "b".repeat(64)),
    };

    const result = planNoteRestoration(receipt, [current]);

    if (blocked) {
      expect(Result.isFailure(result) && result.error).toMatchObject({
        kind: "restore-blocked",
        paths: ["Source.md"],
      });
    } else {
      expect(Result.isSuccess(result) && result.value[0].changes).toEqual([
        {
          ...receipt.rewrites[0].inverse[0],
          fromUtf16: before.length + 8,
          toUtf16: before.length + 14,
        },
      ]);
    }
  },
);

test("restores a repeated label at its original offset after a separate ending changes", () => {
  const { sources, target } = fixture({
    "Target.md": "Target",
    "Source.md": "Harbor\n\nHarbor\n",
  });

  const snapshot = sources[1];
  const inverse = [{ fromUtf16: 0, toUtf16: 6, insertLf: "[Harbor](Target.md)", lineEndings: [] }];

  const receipt = {
    deletionId: v.parse(deletionId, "dc4b7870-49d5-40c6-ad36-f38bd7569855"),
    target,
    rewrites: [{ snapshot, inverse }],
  };

  const current: Snapshot = {
    ...snapshot,
    lineEndings: ["lf", "lf", "crlf"],
    revision: v.parse(revision, "b".repeat(64)),
  };

  const result = planNoteRestoration(receipt, [current]);

  expect(Result.isSuccess(result) && result.value[0].changes).toEqual(inverse);
});

test.each([
  [
    "[a](Target.md)[_b_](Target.md)c [see <!-- private -->label](Target.md)",
    "a|_b_|c see <!-- private -->label",
  ],
  ["#[](Target.md) Heading", "#\u2060 Heading"],
  ["[    *Harbor*](Target.md)", "\u2060    *Harbor*"],
  ["> [    *Harbor*](Target.md)", "> \u2060    *Harbor*"],
  ["1. [    *Harbor*](Target.md)", "1. \u2060    *Harbor*"],
  ["--[-](Target.md)", "--\\-"],
  ["[-](Target.md)--", "\\---"],
  ["#[# Heading](Target.md)", "#\\# Heading"],
  ["# [x ###](Target.md)", "# x \\###"],
  ["# [x  ](Target.md)###", "# x  \\###"],
  ["# [x](Target.md) ###", "# x ###"],
  ["[&am](Target.md)p;", "\\&amp;"],
  ["&am[p;](Target.md)", "&am\u2060p;"],
  ["[&amp;](Target.md)", "&amp;"],
  ["[\\&am](Target.md)p;", "\\&amp;"],
  ["###[ ](Target.md) Heading", "###\u2060  Heading"],
  ["----[](Target.md)", "----\u2060"],
  ["12.[](Target.md) item", "12.\u2060 item"],
  ["::[](Target.md)NoteEmbed[Later]", "::\u2060NoteEmbed[Later]"],
  ["**[](Target.md)*", "**\\*"],
  ["*[](Target.md)**", "**\\*"],
  ["[1](Target.md). item", "1\\. item"],
  ["[12](Target.md)3. item", "123\\. item"],
  ["[foo\n===](Target.md)", "foo\n\\==="],
  ["> See [quoted\n> ===](Target.md)", "> See quoted\n> \\==="],
  ["- - [# title](Target.md)", "- - \\# title"],
  ["- > [# title](Target.md)", "- > \\# title"],
  ["<!-- c -->[# text](Target.md)", "<!-- c -->\\# text"],
  ["[`code`](Target.md)`x`", "`code`\u2060`x`"],
  ["`x`[`code`](Target.md)", "`x`\u2060`code`"],
  ["[`a`](Target.md)[`b`](Target.md)", "`a`\u2060`b`"],
  ["`a`[](Target.md)`b`", "`a`\u2060`b`"],
  ["[a|_b_|c](Target.md)", "a|_b_|c"],
  ["|[_a_](Target.md)", "||_a_"],
  ["| [_u_](Target.md)| other |\n|---|---|", "| _u_| other |\n|---|---|"],
  ["| \\|[_u_](Target.md) | other |\n|---|---|", "| \\|_u_ | other |\n|---|---|"],
  ["**[**a**](Target.md)", "****a**"],
  ["_a_[b](Target.md)", "_a_|b"],
  ["_a_[|b](Target.md)", "_a_\\|b"],
  ["[b](Target.md)_a_", "b|_a_"],
  ["foo_[b](Target.md)", "foo_b"],
  ["[~a~](Target.md)~~c~~", "~a~|~~c~~"],
  ["~[~~a~~](Target.md)", "~|~~a~~"],
  ["[~a~](Target.md)[~b~](Target.md)", "~a~|~b~"],
  ["[!](Target.md)[x](Later.md)", "\\![x](Later.md)"],
  ["[_a_](Target.md)|[b](Later.md)", "_a_\\|[b](Later.md)"],
  ["[a\\\nb](Target.md)", "a\\\nb"],
  ["[![cat](photo.png)](Target.md)", "![cat](photo.png)"],
])("preserves authored formatting when unwrapping %s", (source, expected) => {
  const { campaign, sources, target } = fixture({ "Target.md": "Target", "Source.md": source });
  const result = planNoteDeletion(campaign, target, sources);

  expect(result).toBeSuccess();

  if (Result.isFailure(result)) throw new Error("Deletion was not planned");

  const rewrite = result.value.rewrites[0];
  expect(
    rewrite.changes.reduceRight(
      (text, { fromUtf16, toUtf16, insertLf }) =>
        text.slice(0, fromUtf16) + insertLf + text.slice(toUtf16),
      source,
    ),
  ).toBe(expected);
});
