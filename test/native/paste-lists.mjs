import { join } from "node:path";
import { pfmHeader } from "./draft-fixture.mjs";
import { expectBytes, fixtureDirectory, paste, selectLines } from "./webdriver-fixture.mjs";

export async function expectPastedListAlignment() {
  const note = join(fixtureDirectory(), "Glass Station", "Sessions", "Clipboard Lists.md");
  await $("button=Clipboard Lists").click();
  await selectLines("Paste here", 0, { focusOffset: 10 });
  await paste({ "text/plain": " - First\r\n   - Nested\n - Last\r\n\r\n 1. One\n 2. Two" });

  await expectBytes(note, pfmHeader + "- First\r\n  - Nested\n- Last\r\n\r\n1. One\n2. Two");
}
