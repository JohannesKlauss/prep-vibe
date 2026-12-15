import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
  defaultCreateDirectories,
  notePath,
  revision,
  workspaceHandle,
  type NotePath,
  type TypedNoteEntry,
} from "../../workspace/campaign-workspace";
import { campaignTextSearch } from "./campaign-text-search";

const handle = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");
const base = v.parse(revision, "0".repeat(64));
const transmission = { text: "transmission", words: ["transmission"] };
const campaign = { workspace: handle, createDirectories: defaultCreateDirectories, pdfs: [] };

it("searches live drafts and identifies unreadable notes in a partial result", async () => {
  const draft = note("Relay");
  const unreadable = note("Unavailable log");
  const fixture = { ...campaign, notes: [draft, unreadable] };

  const savedReads: NotePath[] = [];

  const search = campaignTextSearch({
    readOpenDraft(path) {
      return path === draft.path
        ? Option.some({
            note: draft,
            markdownLf: "Live transmission",
            version: { kind: "draft", sessionId: "draft", generation: 1 },
          })
        : Option.none();
    },
    async readNote(_handle, path) {
      savedReads.push(path);

      return Result.fail({ kind: "note-unavailable", message: "Unavailable" });
    },
  });

  const result = await search.search(fixture, transmission, new AbortController().signal);

  expect(savedReads).toEqual([unreadable.path]);
  expect({
    found: result.results.map(({ note }) => note.path),
    unreadable: result.unreadable,
  }).toEqual({
    found: [draft.path],
    unreadable: [unreadable.path],
  });
});

it("keeps the active search usable when a cancelled search still has reads in flight", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.uniqueArray(fc.uuid(), { minLength: 5 }),
      async (scheduler, ids) => {
        const earlier = { ...campaign, notes: ids.map(note) };
        const currentNote = note("Current relay");
        const current = { ...campaign, notes: [currentNote] };
        const abort = new AbortController();
        let inFlight = 0;
        let peak = 0;
        const obsoleteReads: NotePath[] = [];

        const read = scheduler.scheduleFunction(async (path: NotePath) => ({
          path,
          markdownLf: "A transmission",
          lineEndings: [],
          revision: base,
        }));

        const search = campaignTextSearch({
          readOpenDraft: () => Option.none(),
          async readNote(_handle, path) {
            if (abort.signal.aborted && path !== currentNote.path) obsoleteReads.push(path);

            inFlight += 1;
            peak = Math.max(peak, inFlight);
            const value = await read(path);
            inFlight -= 1;

            return Result.succeed(value);
          },
        });

        const stale = search.search(earlier, transmission, abort.signal);
        abort.abort();
        const active = search.search(current, transmission, new AbortController().signal);
        const [abandoned, found] = await scheduler.waitFor(Promise.all([stale, active]));

        expect(abandoned).toEqual({ results: [], unreadable: [] });
        expect(found.results.map(({ note }) => note.path)).toEqual([currentNote.path]);
        expect(search.cached(current, transmission)).toEqual(found);
        expect(obsoleteReads).toEqual([]);
        expect(peak).toBeLessThanOrEqual(4);
      },
    ),
  );
});

function note(title: string): TypedNoteEntry {
  return { title, path: v.parse(notePath, `${title}.md`), properties: { type: "general" } };
}
