import fc from "fast-check";
import { Option } from "byenull";
import { describe, expect, it } from "vitest";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  revision,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { createPassageIndex, rankTextMatches } from "./search-text-ranking";
import { projectSearchPassages, resolveSearchJump } from "./search-note-passages";
import {
  assignSearchShortcuts,
  openSearchVersion,
  parseSearchQuery,
  rankTitleMatches,
} from "./note-search";

const entry = (title: string, file = title) => ({
  title,
  path: v.parse(notePath, `${file}.md`),
  properties: { type: "general" as const },
});

const campaign = {
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
  createDirectories: defaultCreateDirectories,
  notes: [],
};

function query(text: string) {
  const parsed = parseSearchQuery(text);

  if (Option.isNone(parsed)) throw new Error("Expected a query");

  return parsed.value;
}

describe("campaign note search", () => {
  it("ranks exact and prefix titles above title-word matches and caps the group at four", () => {
    const notes = [
      entry("West Relay"),
      entry("Relay Station"),
      entry("A Relay"),
      entry("Relay"),
      entry("Relay Beacon"),
      entry("Rely"),
    ];

    const rows = assignSearchShortcuts(rankTitleMatches(query("  RELAY "), notes));

    expect(rows.map(({ result, shortcut }) => [result.note.title, shortcut])).toEqual([
      ["Relay", "1"],
      ["Relay Beacon", "2"],
      ["Relay Station", "3"],
      ["A Relay", "4"],
    ]);
    expect(rankTitleMatches(query("relay station"), notes).map(({ note }) => note.title)).toEqual([
      "Relay Station",
    ]);
    expect(rankTitleMatches(query("..."), notes)).toEqual([]);
    expect(parseSearchQuery("  ")).toEqual(Option.none());
  });
  it("uses a saved jump only for an unedited open copy of that snapshot", () => {
    const snapshot = { markdownLf: "Before", revision: v.parse(revision, "0".repeat(64)) };
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.nat({ max: 2 }),
        (requestedSaved, preparedForImport, sameText, generation) => {
          const draft = { kind: "draft" as const, generation, sessionId: "tab" };

          const version = openSearchVersion(
            requestedSaved ? "saved" : "draft",
            { snapshot, preparedForImport },
            draft,
            sameText ? snapshot.markdownLf : "After",
          );

          expect(version).toEqual(
            requestedSaved && !preparedForImport && sameText && generation === 0
              ? { kind: "saved", revision: snapshot.revision }
              : draft,
          );
        },
      ),
    );
  });

  it("searches the visible text of PFM passages", () => {
    const note = entry("Signal");
    const context = { campaign, path: note.path };

    const markdownLf = [
      "---\ntype: session\nsecret: Frontmatter leak\n---",
      "# Relay 🚀",
      "Prose with **signal** and [link label](HiddenDestination.md).",
      "<!-- Removed comment -->",
      "%% Private notes %%\n",
      "<!-- prep-vibe:block 114f7624-a19a-43ca-9c2c-b9434052b491 -->",
      "Anchored paragraph.",
      "- [x] Watch the **hatch**\n  - Nested console",
      ":::ReadAloud[Silent **relay**]\nFirst transmission.\n:::",
      "```js\nconst literal = 4;\n```",
    ].join("\n\n");

    const source = {
      note,
      markdownLf,
      version: { kind: "saved" as const, revision: v.parse(revision, "0".repeat(64)) },
    };

    const passages = projectSearchPassages(source, context);
    expect(passages.map(({ text }) => text)).toEqual([
      "Relay 🚀",
      "Prose with signal and link label.",
      "Anchored paragraph.",
      "Watch the hatch",
      "Nested console",
      "Silent relay",
      "First transmission.",
      "const literal = 4;",
    ]);
  });

  it.each([
    { change: "moved", render: (passage: string) => passage, jumps: true },
    { change: "removed", render: () => "No match remains.", jumps: false },
    { change: "duplicated", render: (passage: string) => passage + "\n\n" + passage, jumps: false },
  ])("jumps only to a unique passage when it was $change", async ({ render, jumps }) => {
    const text = fc.string({ unit: fc.constantFrom("a", "🧭", "船", "e\u0301"), minLength: 1 });

    await Promise.resolve(
      fc.assert(
        fc.property(text, text, (prefix, content) => {
          const note = entry("Signal");
          const context = { campaign, path: note.path };
          const target = `Transmission ${content}.`;

          const source = {
            note,
            markdownLf: target,
            version: { kind: "draft" as const, sessionId: "signal", generation: 1 },
          };

          const [passage] = projectSearchPassages(source, context);

          const excerpt = {
            passage,
            text: target,
            tier: "phrase" as const,
            fuseScore: 0,
            highlights: [],
          };

          const before = `# ${prefix}\n\n`;

          const edited = {
            ...source,
            markdownLf: before + render(target),
            version: { ...source.version, generation: 2 },
          };

          const jump = resolveSearchJump(excerpt, edited, context);

          expect(jump).toEqual(
            jumps
              ? Option.some({ fromUtf16: before.length, toUtf16: before.length + target.length })
              : Option.none(),
          );
        }),
      ),
    );
  });

  it("maps rendered literal paragraphs to their original source ranges", () => {
    const note = entry("Literal");
    const markdownLf = "<div>\n\nAlpha\n\nBeta\n\n</div>";

    const passages = projectSearchPassages(
      { note, markdownLf, version: { kind: "draft", sessionId: "literal", generation: 0 } },
      { campaign, path: note.path },
    );

    const beta = passages.find(({ text }) => text === "Beta");
    const from = markdownLf.indexOf("Beta");
    expect(beta?.range).toEqual({ fromUtf16: from, toUtf16: from + 4 });
  });

  it("ranks phrases before word overlap and close spellings, grouping three excerpts within six notes", () => {
    const notes = [
      entry("Typo"),
      entry("Word overlap"),
      entry("Relay record 008"),
      ...Array.from({ length: 5 }, (_, index) => entry(`Extra ${index}`)),
    ];

    const paragraphs = [
      "Rely recrod 008",
      "Record 008 precedes the relay.",
      Array.from({ length: 4 }, (_, index) => `Relay record 008 log ${index}`).join("\n\n"),
      ...Array.from({ length: 5 }, () => "The relay is quiet."),
    ];

    const passages = notes.flatMap((note, index) =>
      projectSearchPassages(
        {
          note,
          markdownLf: paragraphs[index],
          version: { kind: "draft", sessionId: String(index), generation: 0 },
        },
        { campaign, path: note.path },
      ),
    );

    const search = query("relay record 008");
    const results = rankTextMatches(search, createPassageIndex(passages), notes);
    expect(results).toHaveLength(6);
    expect(
      results.slice(0, 3).map((result) => [result.note.title, result.excerpts[0].tier]),
    ).toEqual([
      ["Relay record 008", "phrase"],
      ["Word overlap", "terms"],
      ["Typo", "close-spellings"],
    ]);
    expect(results[0].excerpts.map(({ text }) => text)).toEqual([
      "Relay record 008 log 0",
      "Relay record 008 log 1",
      "Relay record 008 log 2",
    ]);
    expect(
      assignSearchShortcuts([...rankTitleMatches(search, notes), ...results])
        .slice(0, 2)
        .map(({ result, shortcut }) => [result.kind, result.note.title, shortcut]),
    ).toEqual([
      ["title", "Relay record 008", "1"],
      ["text", "Relay record 008", "2"],
    ]);
  });
});
