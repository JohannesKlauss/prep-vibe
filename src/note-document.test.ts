import { expect, it } from "vitest";

import { leadingTitle, renderNote } from "./note-document";

it("keeps a multiline heading readable and displays literal HTML safely", () => {
  const source = "First\n<span>Second</span>\n======\n";

  expect(leadingTitle(source)).toBe("First <span>Second</span>");
  expect(renderNote(source)).toContain("&lt;span&gt;Second&lt;/span&gt;");
});
