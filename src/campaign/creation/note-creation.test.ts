import fc from "fast-check";
import { expect, test } from "vitest";
import * as v from "valibot";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
  type Campaign,
} from "../../workspace/campaign-workspace";
import { planLinkedNote, parseNoteTitle } from "./note-creation";
import { noteTypeOptions, presentNoteTypes } from "./typed-note";
import { noteStarter } from "./note-starter";
import { projectPfm } from "../../authoring/pfm/pfm";
import { notePropertiesFromSnapshot, noteType } from "../notes/note-properties";

const campaign: Campaign = {
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
  notes: [],
  pdfs: [],
  createDirectories: defaultCreateDirectories,
};

test("offers a PC with an Actions checklist and links it from a session", () => {
  const path = v.parse(notePath, "Sessions/Draft.md");
  const markdownLf = "@Ada Vale";
  const query = { fromUtf16: 0, toUtf16: markdownLf.length, title: "Ada Vale" };

  expect(presentNoteTypes(campaign, path, query, { type: "pc", match: 0 })).toMatchObject({
    kind: "choices",
    selected: { label: "PC", summary: "At a Glance, Background, Actions" },
  });
  expect(planLinkedNote({ path, markdownLf }, query, "pc", campaign)).toBeSuccess((value) => {
    expect(value.target).toBe("PCs/Ada Vale.md");
    expect(value.destination).toBe("../PCs/Ada%20Vale.md");
    expect(value.initialMarkdownLf).toBe(
      "---\ntype: pc\n---\n<!-- prep-vibe: pfm-v1 -->\n\n## At a Glance\n\n## Background\n\n## Actions\n\n- [ ] What did they do?\n\n",
    );
    const { projection } = projectPfm(value.initialMarkdownLf, { campaign, path: value.target });
    expect(projection.blocks).toContainEqual(
      expect.objectContaining({
        kind: "list-item",
        task: expect.objectContaining({ checked: false }),
      }),
    );
  });
});

test("plans a Room using the campaign directory and its built-in starter", () => {
  const markdownLf = "🛰 @Écho [船] #2?";

  expect(
    planLinkedNote(
      { path: v.parse(notePath, "Sessions/Draft.md"), markdownLf },
      { fromUtf16: 3, toUtf16: markdownLf.length, title: "Écho [船] #2?" },
      "room",
      { ...campaign, createDirectories: { ...defaultCreateDirectories, room: "rooms" } },
    ),
  ).toBeSuccess((value) => {
    expect(value.target).toBe("rooms/Écho [船] #2?.md");
    expect(value.destination).toBe("../rooms/%C3%89cho%20%5B%E8%88%B9%5D%20%232%3F.md");
    expect(value.initialMarkdownLf).toBe(
      "---\ntype: room\n---\n<!-- prep-vibe: pfm-v1 -->\n\n:::ReadAloud[First impression]\n\n:::\n\n## Features\n\n## Complications\n\n",
    );
  });
});

test("plans a General note in Notes with an escaped label and a relative encoded destination", () => {
  const title = "  Écho [船] #2?  ";
  const markdownLf = "🛰 @" + title + " remains";
  const pos = 3;

  expect(
    planLinkedNote(
      { path: v.parse(notePath, "Sessions/Act 1/Draft.md"), markdownLf },
      { fromUtf16: pos, toUtf16: pos + 1 + title.length, title },
      "general",
      {
        ...campaign,
        notes: [
          { path: v.parse(notePath, "NPCs/Écho [船] #2?.md"), title, properties: { type: "npc" } },
        ],
      },
    ),
  ).toBeSuccess((value) =>
    expect(value).toMatchObject({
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

test.each([
  "\tArchive",
  "Archive\n",
  ".hidden",
  "outside/Archive",
  "outside\\Archive",
  "Archive\u0007",
])("rejects the title %j", (title) => {
  const path = v.parse(notePath, "Draft.md");
  const markdownLf = "@" + title;

  expect(
    planLinkedNote(
      { path, markdownLf },
      { fromUtf16: 0, toUtf16: markdownLf.length, title },
      "general",
      campaign,
    ),
  ).toBeFailure((error) =>
    expect(error).toMatchObject({ name: "InvalidNoteTitleError", cause: expect.any(Array) }),
  );
});

test("rejects a create path occupied by a canonically equivalent Unicode filename", async () => {
  const text = fc.string({ unit: fc.constantFrom("a", "船", "🛰") });

  await Promise.resolve(
    fc.assert(
      fc.property(text, (name) => {
        const title = `Café ${name} archive`;
        const source = { path: v.parse(notePath, "Notes/Draft.md"), markdownLf: `@${title}` };
        const query = { fromUtf16: 0, toUtf16: source.markdownLf.length, title };

        const existing = [
          {
            path: v.parse(notePath, `Notes/Cafe\u0301 ${name} archive.md`),
            title: "Different heading",
            properties: { type: "general" as const },
          },
        ];

        const plan = planLinkedNote(source, query, "general", { ...campaign, notes: existing });

        expect(plan).toBeFailure((error) =>
          expect(error).toMatchObject({ name: "NotePathTakenError", target: `Notes/${title}.md` }),
        );
      }),
    ),
  );
});

test("rejects a query whose range became stale after text was inserted before it", async () => {
  const text = fc.string({ unit: fc.constantFrom("a", "船", "🛰"), minLength: 1 });

  await Promise.resolve(
    fc.assert(
      fc.property(text, (before) => {
        const title = "Archive";

        const source = {
          path: v.parse(notePath, "Notes/Draft.md"),
          markdownLf: `${before}@Archive`,
        };

        const query = { fromUtf16: 0, toUtf16: "@Archive".length, title };

        const plan = planLinkedNote(source, query, "general", campaign);

        expect(plan).toBeFailure((error) =>
          expect(error).toMatchObject({ name: "InvalidNoteQueryRangeError" }),
        );
      }),
    ),
  );
});

test("the sheet and inline planner agree on a new note and the link replaces only the live query", () => {
  const part = fc.string({ unit: fc.constantFrom("a", "🧭", "船", "é", " ", "#", "[", "]") });
  const path = v.parse(notePath, "Draft.md");

  fc.assert(
    fc.property(
      part,
      part,
      part,
      fc.constantFrom(...noteType.options),
      (name, before, after, type) => {
        const title = `  Relay ${name}  `;

        const query = {
          title,
          fromUtf16: before.length,
          toUtf16: before.length + 1 + title.length,
        };

        const markdownLf = before + "@" + title + after;

        expect(parseNoteTitle(title)).toBeSuccess((parsed) => {
          const option = noteTypeOptions(campaign, parsed).find(
            (candidate) => candidate.type === type,
          );

          expect.assert(option?.plan);
          const sheet = option.plan;

          expect(planLinkedNote({ path, markdownLf }, query, type, campaign)).toBeSuccess(
            (inline) => {
              expect(inline).toMatchObject(sheet);
              expect(sheet.target).toBe(`${campaign.createDirectories[type]}/${title.trim()}.md`);
              const edit = inline.linkEdit;
              expect(markdownLf.slice(0, edit.fromUtf16)).toBe(before);
              expect(markdownLf.slice(edit.toUtf16)).toBe(after);
            },
          );
        });
      },
    ),
  );
});

test("an existing title in another directory can be created from the sheet and linked from the picker", () => {
  const catalog: Campaign = {
    ...campaign,
    notes: [
      {
        path: v.parse(notePath, "Locations/Café.md"),
        title: "CAFÉ",
        properties: { type: "location" },
      },
    ],
  };

  const title = "Cafe\u0301";
  const path = v.parse(notePath, "Draft.md");
  const markdownLf = "@" + title;

  expect(parseNoteTitle(title)).toBeSuccess((parsed) => {
    expect(noteTypeOptions(catalog, parsed).find(({ type }) => type === "room")?.plan?.target).toBe(
      `Rooms/${title}.md`,
    );
  });
  const query = { title, fromUtf16: 0, toUtf16: markdownLf.length };

  expect(presentNoteTypes(catalog, path, query, { type: "room", match: 0 })).toMatchObject({
    kind: "match",
    notes: catalog.notes,
    canCreate: false,
  });
  expect(planLinkedNote({ path, markdownLf }, query, "room", catalog)).toBeFailure((error) =>
    expect(error).toMatchObject({ name: "NoteTitleTakenError", title }),
  );
});

test.each(["location", "room"] as const)("opens a %s with an empty Read Aloud block", (type) => {
  const { initialMarkdownLf } = noteStarter(type);

  const { projection } = projectPfm(initialMarkdownLf, {
    campaign,
    path: v.parse(notePath, "Draft.md"),
  });

  const [block] = projection.directives;
  expect.assert(block?.value.kind === "read-aloud");
  expect(block.value.label).toBe("First impression");

  const { fromUtf16, toUtf16 } = block.value.body;
  expect(initialMarkdownLf.slice(fromUtf16, toUtf16)).toBe("\n");
});

test.each(noteType.options)("creates a %s starter without a title heading", (type) => {
  const starter = noteStarter(type);

  const document = projectPfm(starter.initialMarkdownLf, {
    campaign,
    path: v.parse(notePath, "Draft.md"),
  });

  expect(document.titleHeading?.level).not.toBe(1);
  expect(notePropertiesFromSnapshot({ markdownLf: starter.initialMarkdownLf }).type).toBe(type);
});

test("an invalid target directory returns its schema failure to the linked-note caller", () => {
  const title = "Archive";
  const source = { path: v.parse(notePath, "Draft.md"), markdownLf: "@Archive" };
  const query = { title, fromUtf16: 0, toUtf16: source.markdownLf.length };
  const catalog = { ...campaign, createDirectories: { ...defaultCreateDirectories, room: ".." } };

  expect(planLinkedNote(source, query, "room", catalog)).toBeFailure((error) => {
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: "InvalidNoteTargetError", cause: expect.any(Array) });
  });
});
