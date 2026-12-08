import { defaultCreateDirectories } from "../../workspace/campaign-workspace";
import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
  notePath,
  revision,
  workspaceHandle,
  type LineEnding,
} from "../../workspace/campaign-workspace";
import { prepareNote } from "./note-import";
import { pfmMarker } from "../pfm/note-protection";
import { projectPfm } from "../pfm/pfm";

it("preserves literal HTML and multiline Obsidian comments during preparation", () => {
  const path = v.parse(notePath, "Notes/Import.md");

  const original = [
    "# Import",
    "",
    "%%",
    "Secret **hidden**.",
    "",
    "Last line %%",
    "",
    "before <b>**literal**</b> after **visible**",
    "",
    "```note",
    "%% code %%",
    "```",
    "",
  ].join("\n");

  const prepared = prepareNote(
    {
      path,
      revision: v.parse(revision, "a".repeat(64)),
      markdownLf: original,
      lineEndings: Array.from(original.matchAll(/\n/g), () => "lf"),
    },
    "obsidian",
  );

  expect(prepared).toBeSuccess(({ snapshot }) => {
    expect(snapshot.markdownLf).toContain("%%\nSecret **hidden**.\n\nLast line %%");
    expect(snapshot.markdownLf).toContain("before <b>**literal**</b> after *visible*");
    expect(snapshot.markdownLf).toContain("%% code %%");

    const context = {
      campaign: {
        workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
        notes: [],
        createDirectories: defaultCreateDirectories,
      },
      path,
    };

    const rendered = projectPfm(snapshot.markdownLf, context).read();

    expect.assert(rendered.kind === "pfm");
    expect(rendered.safeSource).not.toContain("Secret");
    expect(rendered.safeSource).toContain("%% code %%");
  });
});

it("keeps metadata and its mixed line endings when marking a note as PFM", async () => {
  const word = fc.string({ unit: fc.constantFrom("a", "🧭", "船", "e\u0301") });
  const ending = fc.constantFrom<LineEnding>("lf", "crlf", "cr");

  await Promise.resolve(
    fc.assert(
      fc.property(word, fc.tuple(ending, ending, ending), (title, lineEndings) => {
        const header = `---\ntitle: "Relay ${title}"\n---\n`;
        const body = "# Opening";

        const original = {
          path: v.parse(notePath, "Notes/Import.md"),
          revision: v.parse(revision, "a".repeat(64)),
          markdownLf: header + body,
          lineEndings,
        };

        const prepared = prepareNote(original, "pfm");

        expect(prepared).toBeSuccess(({ snapshot }) => {
          expect(snapshot.markdownLf).toBe(`${header}${pfmMarker}\n\n${body}`);
          expect(snapshot.lineEndings.slice(0, lineEndings.length)).toEqual(lineEndings);
        });
      }),
    ),
  );
});

it.each(["pfm", "obsidian"] as const)(
  "opens already marked PFM without staging a second import as %s",
  async (format) => {
    await Promise.resolve(
      fc.assert(
        fc.property(fc.string({ unit: "grapheme" }), (body) => {
          const snapshot = {
            path: v.parse(notePath, "Notes/Import.md"),
            revision: v.parse(revision, "a".repeat(64)),
            markdownLf: `${pfmMarker}\n\n${body}`,
            lineEndings: [
              "crlf",
              "cr",
              ...Array.from(body.matchAll(/\n/g), () => "lf" as const),
            ] as const,
          };

          const prepared = prepareNote(snapshot, format);

          expect(prepared).toBeSuccess((value) => {
            expect(value).toEqual({ snapshot, preparation: undefined, notices: [] });
          });
        }),
      ),
    );
  },
);
