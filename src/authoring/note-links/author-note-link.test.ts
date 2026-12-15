import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { projectPfm } from "../pfm/pfm";
import { authorNoteLink } from "./author-note-link";
import { resolveNoteLink } from "./note-destination";

const name = fc
  .string({
    unit: fc.constantFrom("a", " ", "🧭", "船", "e\u0301", "[", "]", "*", "#", "%", "?", "(", ")"),
  })
  .map((text) => "x" + text + "z");

const directory = fc.array(name, { maxLength: 3 });

const campaign = {
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
  pdfs: [],
  createDirectories: defaultCreateDirectories,
  notes: [],
};

it("replaces only the query with a link to the selected note across nested campaign folders", () => {
  fc.assert(
    fc.property(
      directory,
      directory,
      directory,
      name,
      name,
      (shared, from, to, filename, title) => {
        const host = v.parse(notePath, [...shared, ...from, "Draft.md"].join("/"));

        const target = {
          path: v.parse(notePath, [...shared, ...to, filename + ".md"].join("/")),
          title,
          properties: { type: "general" as const },
        };

        const prefix = "Before 🛰 ";
        const suffix = " after.";
        const source = prefix + "@query" + suffix;
        const range = { fromUtf16: prefix.length, toUtf16: source.length - suffix.length };
        const { destination, linkEdit } = authorNoteLink(host, target, range);
        expect(linkEdit).toMatchObject({ ...range, lineEndings: [] });

        const markdown =
          source.slice(0, linkEdit.fromUtf16) + linkEdit.insertLf + source.slice(linkEdit.toUtf16);

        const context = { path: host, campaign: { ...campaign, notes: [target] } };
        const { projection } = projectPfm(markdown, context);
        expect(projection.inline).toMatchObject([
          {
            kind: "link",
            range: { fromUtf16: prefix.length, toUtf16: markdown.length - suffix.length },
            target: { kind: "campaign-note", path: target.path, fragment: "" },
          },
        ]);
        expect(resolveNoteLink({ path: host, campaign }, destination)).toEqual({
          kind: "inert",
          destination,
        });
      },
    ),
  );
});

it("keeps a literal percent escape in a filename distinct from a path separator", () => {
  const host = v.parse(notePath, "Notes/Draft.md");
  const target = { path: v.parse(notePath, "Notes/Deck%2F#1.md"), title: "Hatch [B]" };
  const link = authorNoteLink(host, target, { fromUtf16: 4, toUtf16: 6 });
  expect(link.destination).toBe("Deck%252F%231.md");
  expect(link.linkEdit.insertLf).toBe("[Hatch \\[B\\]](<Deck%252F%231.md>)");
});
