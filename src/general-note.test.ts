import { expect, test } from "vitest";
import * as v from "valibot";
import { notePath, workspaceHandle } from "./campaign-workspace";
import { planGeneralNote } from "./general-note";
import { planTypedNote } from "./typed-note";

test("plans a Room using the campaign directory and its built-in starter", () => {
  const markdownLf = "🛰 @Écho [船] #2?";

  const directories = {
    general: "Notes",
    session: "Sessions",
    npc: "NPCs",
    room: "rooms",
    location: "Locations",
    item: "Items",
    faction: "Factions",
  };

  const campaign = {
    workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
    notes: [],
    createDirectories: directories,
  };

  expect(
    planTypedNote(
      { path: v.parse(notePath, "Sessions/Draft.md"), markdownLf },
      { fromUtf16: 3, toUtf16: markdownLf.length, title: "Écho [船] #2?" },
      "room",
      campaign,
      directories,
    ),
  ).toBeSuccess((value) => {
    expect(value.target).toBe("rooms/Écho [船] #2?.md");
    expect(value.destination).toBe("../rooms/%C3%89cho%20%5B%E8%88%B9%5D%20%232%3F.md");
    expect(value.initialMarkdownLf).toBe(
      "---\ntype: room\n---\n<!-- prep-vibe: pfm-v1 -->\n\n# Écho \\[船\\] \\#2?\n\n## First impression\n\n## Features\n\n## Complications\n\n",
    );
  });
});

test("plans a General note in Notes with an escaped label and a relative encoded destination", () => {
  const title = "  Écho [船] #2?  ";
  const markdownLf = "🛰 @" + title + " remains";
  const pos = 3;

  expect(
    planGeneralNote(
      { path: v.parse(notePath, "Sessions/Act 1/Draft.md"), markdownLf },
      { fromUtf16: pos, toUtf16: pos + 1 + title.length, title },
      [{ path: v.parse(notePath, "NPCs/Écho [船] #2?.md"), title }],
    ),
  ).toBeSuccess((value) =>
    expect(value).toEqual({
      target: "Notes/Écho [船] #2?.md",
      title: "Écho [船] #2?",
      destination: "../../Notes/%C3%89cho%20%5B%E8%88%B9%5D%20%232%3F.md",
      linkEdit: {
        fromUtf16: pos,
        toUtf16: pos + 1 + title.length,
        insertLf: "[Écho \\[船\\] #2?](<../../Notes/%C3%89cho%20%5B%E8%88%B9%5D%20%232%3F.md>)",
        lineEndings: [],
      },
    }),
  );
});

test.each([".hidden", "outside/Archive", "outside\\Archive", "Archive\u0007"])(
  "rejects the title %j",
  (title) => {
    const path = v.parse(notePath, "Draft.md");
    const markdownLf = "@" + title;

    expect(
      planGeneralNote(
        { path, markdownLf },
        { fromUtf16: 0, toUtf16: markdownLf.length, title },
        [],
      ),
    ).toBeFailure((error) => expect(error).toBe("invalid-title"));
  },
);

test("rejects a stale query range and an occupied General-note path", () => {
  const path = v.parse(notePath, "Notes/Draft.md");
  const source = { path, markdownLf: "😀 @Archive" };
  const query = { fromUtf16: 3, toUtf16: 11, title: "Archive" };
  const existing = [{ path: v.parse(notePath, "Notes/Archive.md"), title: "Different heading" }];

  expect(planGeneralNote(source, query, existing)).toBeFailure((error) =>
    expect(error).toBe("path-taken"),
  );
  expect(planGeneralNote(source, { ...query, fromUtf16: 1 }, [])).toBeFailure((error) =>
    expect(error).toBe("invalid-query-range"),
  );
});
