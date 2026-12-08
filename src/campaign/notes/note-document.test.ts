import { expect, it } from "vitest";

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
