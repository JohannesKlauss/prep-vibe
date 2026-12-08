import { Result } from "@praha/byethrow";
import fc from "fast-check";
import { expect, test } from "vite-plus/test";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  revision,
  workspaceHandle,
  type Campaign,
  type Snapshot,
} from "../../workspace/campaign-workspace";
import { planNoteDeletion } from "./note-deletion";
import { notePropertiesFromSnapshot } from "../notes/note-properties";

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
});

test("counts live references to a note without counting identical commented references", async () => {
  const label = fc.string({ unit: fc.constantFrom("a", "🛰", "船", "e\u0301"), minLength: 1 });

  await Promise.resolve(
    fc.assert(
      fc.property(fc.array(label, { minLength: 1 }), fc.array(label), (visible, hidden) => {
        const live = visible.map((text) => `[${text}](Target.md)`);
        const comments = [...visible, ...hidden].map((text) => `<!-- [${text}](Target.md) -->`);

        const { campaign, sources, target } = fixture({
          "Target.md": "Target",
          "Source.md": [...comments, ...live].join("\n\n"),
        });

        const plan = planNoteDeletion(campaign, target, sources);

        expect(plan).toBeSuccess(({ occurrences }) => {
          expect(occurrences.map(({ excerpt }) => excerpt)).toEqual(live);
        });
      }),
    ),
  );
});
