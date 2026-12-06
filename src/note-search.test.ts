import { Result } from "@praha/byethrow";
import { campaignTextSearch } from "./campaign-text-search";
import { Option } from "byenull";
import { describe, expect, it, vi } from "vitest";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  revision,
  workspaceHandle,
} from "./campaign-workspace";
import { createPassageIndex, rankTextMatches } from "./search-text-ranking";
import { projectSearchPassages, resolveSearchJump } from "./search-note-passages";
import { assignSearchShortcuts, parseSearchQuery, rankTitleMatches } from "./note-search";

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
  it("searches visible PFM passages at UTF-16 offsets and relocates only unique passages", () => {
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
    const passage = passages[2];
    expect(markdownLf.slice(passage.range.fromUtf16, passage.range.toUtf16)).toBe(
      "Anchored paragraph.",
    );

    const excerpt = {
      passage,
      text: passage.text,
      tier: "phrase" as const,
      fuseScore: 0,
      highlights: [],
    };

    const draft = { kind: "draft" as const, sessionId: "test-draft", generation: 1 };

    const moved = {
      ...source,
      version: draft,
      markdownLf: markdownLf.replace("Anchored paragraph.", "# Detour\n\nAnchored paragraph."),
    };

    const jump = resolveSearchJump(excerpt, moved, context);
    const start = moved.markdownLf.indexOf(passage.text);
    expect(jump).toEqual(Option.some({ fromUtf16: start, toUtf16: start + passage.text.length }));
    expect(
      resolveSearchJump(
        excerpt,
        { ...moved, markdownLf: moved.markdownLf + "\n\n" + passage.text },
        context,
      ),
    ).toEqual(Option.none());
    expect(
      resolveSearchJump(excerpt, { ...moved, markdownLf: "The passage was removed." }, context),
    ).toEqual(Option.none());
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
  it("uses live drafts, stops obsolete reads at the concurrency limit, and reports a partial corpus", async () => {
    const notes = Array.from({ length: 10 }, (_, index) => entry(`Note ${index}`));
    const fixture = { ...campaign, notes };
    const pending = new Map<string, () => void>();
    const calls: string[] = [];

    const search = campaignTextSearch({
      readOpenDraft(path) {
        return Option.some(
          path === notes[0].path
            ? {
                note: notes[0],
                markdownLf: "live transmission",
                version: { kind: "draft", sessionId: "draft", generation: 1 },
              }
            : undefined,
        );
      },
      async readNote(_handle, path) {
        calls.push(path);
        await new Promise<void>((resolve) => pending.set(path, resolve));

        return path === notes[1].path
          ? Result.fail({ kind: "note-unavailable", message: "Unavailable" } as const)
          : Result.succeed({
              path,
              markdownLf: "saved transmission",
              lineEndings: [],
              revision: v.parse(revision, "0".repeat(64)),
            });
      },
    });

    function releasePendingReads() {
      pending.forEach((resolve) => resolve());
      pending.clear();
    }

    search.refresh(fixture.workspace);
    const obsolete = new AbortController();
    const first = search.search(fixture, query("obsolete"), obsolete.signal);
    await Promise.resolve();
    expect(calls).toHaveLength(4);
    obsolete.abort();

    releasePendingReads();
    await first;
    expect(calls).toHaveLength(4);

    const current = search.search(
      fixture,
      query("live transmission"),
      new AbortController().signal,
    );

    await vi.waitFor(() => expect(calls).toHaveLength(8));

    releasePendingReads();
    await vi.waitFor(() => expect(calls).toHaveLength(12));

    releasePendingReads();
    await vi.waitFor(() => expect(calls).toHaveLength(13));

    releasePendingReads();

    const outcome = await current;
    expect(calls).not.toContain(notes[0].path);
    expect(outcome.results[0]?.note.path).toBe(notes[0].path);
    expect(outcome.unreadable).toEqual([notes[1].path]);
    expect(search.cached(fixture, query("saved transmission"))?.results).toHaveLength(6);
  });
});
