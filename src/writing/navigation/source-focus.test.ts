import fc from "fast-check";
import * as v from "valibot";
import { expect, it } from "vitest";
import { blockAnchor, projectPfm } from "../../authoring/pfm/pfm";
import { serializeBlockAnchor } from "../../authoring/blocks/pfm-blocks";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
} from "../../workspace/campaign-workspace";
import { tabId } from "../note-tabs/tab-transitions";
import { resolveSourceFocus, sourceFocusPosition } from "./source-focus";

const path = v.parse(notePath, "Notes/The Relay Gallery.md");
const tab = v.parse(tabId, "6a92bca9-6395-46e7-9e1d-33212c6ebc23");

const context = {
  path,
  campaign: {
    workspace: v.parse(workspaceHandle, tab),
    notes: [],
    createDirectories: defaultCreateDirectories,
  },
};

it("uses the current block body after a move and rejects duplicate anchors", () => {
  fc.assert(
    fc.property(fc.uuid(), fc.array(fc.constantFrom("relay", "🛰️", "station")), (id, lines) => {
      const anchor = v.parse(blockAnchor, id);
      const marker = serializeBlockAnchor(anchor);
      const prefix = ["# Source", ...lines].join("\n\n");
      const passage = ":::StatSheet[Renamed statistics]\n\n- *Hits:* 42\n\n:::";
      const moved = `${prefix}\n\n${marker}\n${passage}\n\nOther passage.`;
      const source = projectPfm(moved, context);
      const intent = { tab, path, anchor, requestId: 1 };

      expect(resolveSourceFocus(source, intent)).toBeSuccess((target) =>
        expect(target).toBeSome((block) =>
          expect(sourceFocusPosition(source, block)).toBe(moved.indexOf("*Hits:* 42") + 8),
        ),
      );
      expect(
        resolveSourceFocus(projectPfm(`${moved}\n\n${marker}\nAnother.`, context), intent),
      ).toBeFailure((error) => expect(error).toBe("ambiguous-block"));
    }),
  );
});

it("keeps block syntax intact when typing into the focused body", () => {
  const sectionBodies = [
    { source: "```text\nClue\n```", expected: "```text\nNewClue\n```" },
    { source: "- [ ] Clue", expected: "- [ ] NewClue" },
    { source: "| Clue | Time |\n| --- | --- |", expected: "| NewClue | Time |\n| --- | --- |" },
    {
      source: ":::Callout[Alert](kind=warning)\n\nClue\n\n:::",
      expected: ":::Callout[Alert](kind=warning)\n\nNewClue\n\n:::",
    },
    { source: ":::Custom[Alert]\n\nClue\n\n:::", expected: ":::Custom[Alert]\n\nNewClue\n\n:::" },
    { source: "\\*Clue", expected: "\\*NewClue" },
  ];

  fc.assert(
    fc.property(
      fc.uuid(),
      fc.array(fc.constantFrom("relay", "🛰️", "station")),
      fc.constantFrom(...sectionBodies),
      (id, preceding, body) => {
        const anchor = v.parse(blockAnchor, id);
        const marker = serializeBlockAnchor(anchor);
        const prefix = ["# Source", ...preceding, marker + "\n## Opening", ""].join("\n\n");
        const markdown = prefix + body.source;
        const source = projectPfm(markdown, context);

        expect(resolveSourceFocus(source, { tab, path, anchor, requestId: 1 })).toBeSuccess(
          (target) =>
            expect(target).toBeSome((block) => {
              const position = sourceFocusPosition(source, block);
              const typed = markdown.slice(0, position) + "New" + markdown.slice(position);

              expect(typed).toBe(prefix + body.expected);
            }),
        );
      },
    ),
  );
});
