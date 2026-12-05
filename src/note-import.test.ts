import { defaultCreateDirectories } from "./campaign-workspace";
import * as v from "valibot";
import { expect, it } from "vitest";
import { notePath, revision, workspaceHandle } from "./campaign-workspace";
import { prepareNote } from "./note-import";
import { projectPfm } from "./pfm";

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

    expect(rendered.kind).toBe("pfm");
    expect(JSON.stringify(rendered)).not.toContain("Secret");
    expect(JSON.stringify(rendered)).toContain("%% code %%");
  });
});
