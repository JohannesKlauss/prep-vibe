import fc from "fast-check";
import { expect, it } from "vitest";

import { notePropertiesFromSnapshot, noteType } from "./note-properties";
import frontmatter from "../../../test/fixtures/frontmatter.json";
import { leadingTitle, renderNote } from "./note-document";

it("keeps a multiline heading readable and displays literal HTML safely", () => {
  const source = "First\n<span>Second</span>\n======\n";

  expect(leadingTitle(source)).toBe("First <span>Second</span>");
  expect(renderNote(source)).toContain("&lt;span&gt;Second&lt;/span&gt;");
});

it.each(frontmatter)(
  "reads $name consistently with the campaign catalog",
  ({ source, title, html }) => {
    expect(leadingTitle(source)).toBe(title ?? undefined);
    expect(renderNote(source)).toBe(html);
  },
);

it("assigns an authored parent only to a Room in the catalog", () => {
  fc.assert(
    fc.property(fc.constantFrom(...noteType.options), fc.string(), (type, parent) => {
      const markdownLf = `---\ntype: ${type}\nparent: ${JSON.stringify(parent)}\n---\n`;
      expect(notePropertiesFromSnapshot({ markdownLf })).toEqual(
        type === "room" ? { type, parent } : { type },
      );
    }),
  );
});
