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
const other = v.parse(notePath, "Notes/Other.md");
const tab = v.parse(tabId, "6a92bca9-6395-46e7-9e1d-33212c6ebc23");

const context = {
  path,
  campaign: {
    workspace: v.parse(workspaceHandle, tab),
    notes: [{ path: other, title: "Other", properties: { type: "general" as const } }],
    pdfs: [],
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
    {
      source: "> - ```text\n> \n>   Clue\n>   ```",
      expected: "> - ```text\n> \n>   ClueNew\n>   ```",
    },
    {
      source: "> 1. ```text\n>\n>    Clue\n>    ```",
      expected: "> 1. ```text\n>\n>    ClueNew\n>    ```",
    },
    {
      source: "> > - ```text\n> >\n> >   Clue\n> >   ```",
      expected: "> > - ```text\n> >\n> >   ClueNew\n> >   ```",
    },
    { source: "> - ```text\n>\n>\tClue\n>\t```", expected: "> - ```text\n>\n>\tClueNew\n>\t```" },
    { source: "> - ```text\n> \n>   \n>   ```", expected: "> - ```text\n> \n>   New\n>   ```" },
    { source: "> ```text\n> Clue\n> ```", expected: "> ```text\n> ClueNew\n> ```" },
    { source: "```text\nClue\n```", expected: "```text\nClueNew\n```" },
    { source: "- ```text\n  Clue\n  ```", expected: "- ```text\n  ClueNew\n  ```" },
    { source: "- ```text\n\n  Clue\n  ```", expected: "- ```text\n\n  ClueNew\n  ```" },
    { source: "```text\n\n```", expected: "```text\nNew\n```" },
    { source: "  ```text\n\n  ```", expected: "  ```text\nNew\n  ```" },
    { source: "- [ ] Clue", expected: "- [ ] NewClue" },
    { source: "- [ ] ", expected: "- [ ] New" },
    { source: "1. [x]\t", expected: "1. [x]\tNew" },
    { source: "- ", expected: "- New" },
    { source: "1. ", expected: "1. New" },
    { source: "| Clue | Time |\n| --- | --- |", expected: "| NewClue | Time |\n| --- | --- |" },
    {
      source: ":::Callout[Alert](kind=warning)\n\nClue\n\n:::",
      expected: ":::Callout[Alert](kind=warning)\n\nNewClue\n\n:::",
    },
    { source: ":::Custom[Alert]\n\nClue\n\n:::", expected: ":::Custom[Alert]\n\nNewClue\n\n:::" },
    {
      source: ":::StatSheet[Relay]\n\n- *Hits:* 7\n\n:::",
      expected: ":::StatSheet[Relay]\n\n- *Hits:* New7\n\n:::",
    },
    { source: "\\*Clue", expected: "\\*NewClue" },
    { source: "![Map](floor-plan.png)", expected: "New![Map](floor-plan.png)" },
    {
      source: ":::Callout[Alert](kind=warning)\n\n![Map](floor-plan.png)\n\n:::",
      expected: ":::Callout[Alert](kind=warning)\n\nNew![Map](floor-plan.png)\n\n:::",
    },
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

              expect(position).toBeDefined();

              const typed = markdown.slice(0, position) + "New" + markdown.slice(position);

              expect(typed).toBe(prefix + body.expected);
            }),
        );
      },
    ),
  );
});

it("keeps identity-bearing links intact and avoids bare heading markers", () => {
  const references = [
    { source: "[c][]\n\n[c]: Other.md", link: "[c][]" },
    { source: "[c][alias]\n\n[alias]: Other.md", link: "[c][alias]" },
    { source: "[c]\n\n[c]: Other.md", link: "[c]" },
    { source: "<https://example.test>", link: "<https://example.test>" },
  ];

  fc.assert(
    fc.property(fc.uuid(), fc.constantFrom(...references), (id, reference) => {
      const anchor = v.parse(blockAnchor, id);
      const marker = serializeBlockAnchor(anchor);
      const prefix = `# Source\n\n${marker}\n`;
      const intent = { tab, path, anchor, requestId: 1 };
      const markdown = prefix + reference.source;
      const source = projectPfm(markdown, context);

      expect(resolveSourceFocus(source, intent)).toBeSuccess((target) =>
        expect(target).toBeSome((block) => {
          const position = sourceFocusPosition(source, block);

          expect(position).toBe(prefix.length);

          const edited = projectPfm(
            markdown.slice(0, position) + "New" + markdown.slice(position),
            context,
          );

          expect(edited.markdownLf).toContain("New" + reference.link);
          expect(source.readBindings()).toBeSuccess((before) =>
            expect(edited.readBindings()).toBeSuccess((after) =>
              expect(after.map(({ destination }) => destination)).toEqual(
                before.map(({ destination }) => destination),
              ),
            ),
          );
        }),
      );

      const heading = projectPfm(prefix + "##", context);

      expect(resolveSourceFocus(heading, intent)).toBeSuccess((target) =>
        expect(target).toBeSome((block) =>
          expect(sourceFocusPosition(heading, block)).toBeUndefined(),
        ),
      );

      const editable = projectPfm(prefix + "## ", context);

      expect(resolveSourceFocus(editable, intent)).toBeSuccess((target) =>
        expect(target).toBeSome((block) =>
          expect(sourceFocusPosition(editable, block)).toBe(editable.markdownLf.length),
        ),
      );
    }),
  );
});

it("opens bodyless components without putting the caret on their wrapper", () => {
  const component = fc.constantFrom(
    '<NoteEmbed destination="Other.md" />',
    '<NpcStatBlock label="Guard" note="Other.md" />',
  );

  fc.assert(
    fc.property(fc.uuid(), component, (id, opening) => {
      const anchor = v.parse(blockAnchor, id);
      const marker = serializeBlockAnchor(anchor);
      const source = projectPfm(`# Source\n\n${marker}\n${opening}`, context);

      expect(resolveSourceFocus(source, { tab, path, anchor, requestId: 1 })).toBeSuccess(
        (target) =>
          expect(target).toBeSome((block) =>
            expect(sourceFocusPosition(source, block)).toBeUndefined(),
          ),
      );
    }),
  );
});

it("places the caret before editable literal body tokens", () => {
  const literals = [
    { source: "<strong>Clue</strong>", expected: "New<strong>Clue</strong>" },
    { source: "{clue}", expected: "New{clue}" },
    { source: "[](Other.md)", expected: "New[](Other.md)" },
    { source: "[ ](Other.md)", expected: "New[ ](Other.md)" },
    { source: "[Clue][missing]", expected: "New[Clue][missing]" },
  ];

  fc.assert(
    fc.property(fc.uuid(), fc.constantFrom(...literals), (id, body) => {
      const anchor = v.parse(blockAnchor, id);
      const marker = serializeBlockAnchor(anchor);
      const prefix = `# Source\n\n${marker}\n:::ReadAloud[Scene]\n\n`;
      const suffix = "\n\n:::";
      const markdown = prefix + body.source + suffix;
      const source = projectPfm(markdown, context);
      const intent = { tab, path, anchor, requestId: 1 };

      expect(resolveSourceFocus(source, intent)).toBeSuccess((target) =>
        expect(target).toBeSome((block) => {
          const position = sourceFocusPosition(source, block);
          const typed = markdown.slice(0, position) + "New" + markdown.slice(position);

          expect(typed).toBe(prefix + body.expected + suffix);
        }),
      );
    }),
  );
});

it("uses authored blank directive lines and leaves hidden or structural lines alone", () => {
  const bodies = [
    { markdown: "\n\n", typed: "New\n\n" },
    { markdown: "<!-- hidden\n \n-->\n  \n", typed: "<!-- hidden\n \n-->\n  New\n" },
  ];

  fc.assert(
    fc.property(fc.uuid(), fc.constantFrom(...bodies), (id, body) => {
      const anchor = v.parse(blockAnchor, id);
      const marker = serializeBlockAnchor(anchor);
      const prefix = `# Source\n\n${marker}\n:::ReadAloud[Scene]\n`;
      const markdown = prefix + body.markdown + ":::";
      const source = projectPfm(markdown, context);
      const intent = { tab, path, anchor, requestId: 1 };

      expect(resolveSourceFocus(source, intent)).toBeSuccess((target) =>
        expect(target).toBeSome((block) => {
          const position = sourceFocusPosition(source, block);
          const typed = markdown.slice(0, position) + "New" + markdown.slice(position);

          expect(typed).toBe(prefix + body.typed + ":::");
        }),
      );

      const protectedBody = projectPfm(prefix + "<!-- hidden\n \n-->\n:::", context);

      expect(resolveSourceFocus(protectedBody, intent)).toBeSuccess((target) =>
        expect(target).toBeSome((block) =>
          expect(sourceFocusPosition(protectedBody, block)).toBe(prefix.indexOf("Scene")),
        ),
      );
    }),
  );
});

it("keeps literal references and blank link labels intact when an anchored paragraph is edited", () => {
  const links = [
    { markdown: "[Clue][missing]", typed: "New[Clue][missing]" },
    { markdown: "[ ](Other.md)", typed: "New[ ](Other.md)" },
    { markdown: "[Clue](Other.md)", typed: "[NewClue](Other.md)" },
  ];

  fc.assert(
    fc.property(fc.uuid(), fc.constantFrom(...links), (id, link) => {
      const anchor = v.parse(blockAnchor, id);
      const marker = serializeBlockAnchor(anchor);
      const prefix = `# Source\n\n${marker}\n`;
      const markdown = prefix + link.markdown;
      const source = projectPfm(markdown, context);

      expect(resolveSourceFocus(source, { tab, path, anchor, requestId: 1 })).toBeSuccess(
        (target) =>
          expect(target).toBeSome((block) => {
            const position = sourceFocusPosition(source, block);
            const typed = markdown.slice(0, position) + "New" + markdown.slice(position);

            expect(typed).toBe(prefix + link.typed);
            expect(projectPfm(typed, context).readBindings()).toBeSuccess((after) =>
              expect(source.readBindings()).toBeSuccess((before) =>
                expect(after.map(({ destination }) => destination)).toEqual(
                  before.map(({ destination }) => destination),
                ),
              ),
            );
          }),
      );
    }),
  );
});
