import { EditorView } from "@codemirror/view";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor, within } from "storybook/test";
import {
  glassStationWorkspace,
  glassStationWorkspaceFromNotes,
} from "../../../test/glass-station-workspace";
import { primaryModifier, setViewport } from "../../../test/writing-screen";
import WritingScreen from "../WritingScreen.svelte";
import type { BuiltInBlockKind } from "../../authoring/blocks/pfm-block-catalog";
import type { BlockSpan, Directive } from "../../authoring/pfm/pfm-tree";
import { pfmMarker } from "../../authoring/pfm/note-protection";

const meta = {
  title: "Campaign/Writing Caret",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

const metadata = `---\ntitle: Relay\n---\n${pfmMarker}\n<!-- hidden -->\n`;
const relaySource = `---\ntitle: Relay\n---\n${pfmMarker}\n# Signal\n<!-- hidden -->\nListen.`;

function relayNote(source = relaySource) {
  return { workspace: glassStationWorkspaceFromNotes(new Map([["Notes/Relay.md", source]])) };
}

async function openRelay({ canvas, userEvent }: Parameters<NonNullable<Story["play"]>>[0]) {
  await userEvent.click(await canvas.findByRole("button", { name: "Relay" }));
  const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
  const view = EditorView.findFromDOM(editor);

  if (!view) throw new Error("Missing editor");

  editor.focus();

  return { editor, view, mod: primaryModifier() };
}

export const SelectEditableText: Story = {
  args: relayNote(),
  play: async (context) => {
    const { userEvent } = context;
    const { editor, view, mod } = await openRelay(context);
    const selectAll = `{${mod}>}a{/${mod}}`;
    await userEvent.keyboard(selectAll);
    const data = new DataTransfer();
    editor.dispatchEvent(
      new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    await expect(data.getData("text/plain")).toBe("# Signal\nListen.");

    await userEvent.keyboard("X");
    await waitFor(() => expect(view.state.sliceDoc()).toBe(metadata + "X"));
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await userEvent.keyboard(selectAll);
    data.setData("text/plain", "Pasted");
    editor.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    await expect(view.state.sliceDoc()).toBe(metadata + "Pasted");
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await userEvent.keyboard(selectAll);
    await userEvent.keyboard("{Backspace}");
    await expect(view.state.sliceDoc()).toBe(metadata);
    await userEvent.keyboard("Y");
    await waitFor(() => expect(view.state.sliceDoc()).toBe(metadata + "Y"));
  },
};

export const MoveAfterSelectAll: Story = {
  args: relayNote(),
  play: async (context) => {
    const { view, mod } = await openRelay(context);
    await context.userEvent.keyboard(`{${mod}>}a{/${mod}}{ArrowRight}X`);
    await waitFor(() => expect(view.state.sliceDoc()).toBe(relaySource + "X"));
  },
};

export const NewlineAfterSelectAll: Story = {
  args: relayNote(),
  play: async (context) => {
    const { view, mod } = await openRelay(context);

    for (const enter of ["{Enter}", "{Shift>}{Enter}{/Shift}"]) {
      await context.userEvent.keyboard(`{${mod}>}a{/${mod}}${enter}X`);
      await waitFor(() => expect(view.state.sliceDoc()).toBe(metadata + "\nX"));
      await context.userEvent.keyboard(`{${mod}>}z{/${mod}}{${mod}>}z{/${mod}}`);
      await expect(view.state.sliceDoc()).toBe(relaySource);
    }
  },
};

export const TypeAfterDeletingBeforeComment: Story = {
  args: relayNote("Text\n<!-- hidden -->\n"),
  play: async (context) => {
    const { view, mod } = await openRelay(context);
    await context.userEvent.keyboard(`{${mod}>}a{/${mod}}{Backspace}X`);
    await waitFor(() => expect(view.state.sliceDoc()).toBe("<!-- hidden -->\nX"));
  },
};

export const ComposeAfterSelectAll: Story = {
  args: relayNote(),
  play: async (context) => {
    if (import.meta.env.MODE !== "test") return;

    const { cdp } = await import("vitest/browser");
    const { view, mod } = await openRelay(context);
    const selectAll = `{${mod}>}a{/${mod}}`;

    await context.userEvent.keyboard(selectAll);
    await cdp().send("Input.imeSetComposition", {
      text: "かな",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await waitFor(() => expect(view.state.sliceDoc()).toContain("かな"));
    await cdp().send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    await waitFor(() => expect(view.state.sliceDoc()).toBe(relaySource));

    await context.userEvent.keyboard(selectAll);
    await cdp().send("Input.imeSetComposition", {
      text: "かな",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await cdp().send("Input.insertText", { text: "仮名" });
    await waitFor(() => expect(view.state.sliceDoc()).toBe(metadata + "仮名"));
    await context.userEvent.keyboard("X");
    await waitFor(() => expect(view.state.sliceDoc()).toBe(metadata + "仮名X"));
    await context.userEvent.keyboard(`{${mod}>}z{/${mod}}{${mod}>}z{/${mod}}`);
    await expect(view.state.sliceDoc()).toBe(relaySource);
  },
};

export const SelectMetadataOnlyNote: Story = {
  args: {
    workspace: glassStationWorkspaceFromNotes(new Map([["Notes/Empty.md", pfmMarker]])),
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Empty" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const mod = primaryModifier();
    editor.focus();
    await userEvent.keyboard(`{${mod}>}a{/${mod}}`);
    const data = new DataTransfer();
    editor.dispatchEvent(
      new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    await expect(data.getData("text/plain")).toBe("");
  },
};

export const BlankAfterRandomTable: Story = {
  beforeEach: () => setViewport(1000, 3800),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Block catalog" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await expect(await canvas.findByRole("button", { name: "Roll d12" })).toBeVisible();

    if (import.meta.env.MODE !== "test") return;

    const { clickVisualRow, editableRows, expectCaretOn, pressArrow } =
      await import("../../../test/writing-caret");

    const rows = editableRows(editor);
    const after = rows.findIndex(({ text }) => text === "The crew records the signal.");
    await expect(rows[after - 1].text).toBe("");
    await clickVisualRow(rows[after]);
    await expectCaretOn(editor, rows[after], "Click after the table");
    await pressArrow("Up");
    await expectCaretOn(editor, rows[after - 1], "Up from prose after the table");
  },
};

const builtInBlocks = {
  "wants-and-requests": "Wants and requests",
  "faction-stance": "Faction stance",
  clue: "Clue",
  loot: "Loot",
  lore: "Lore",
  "read-aloud": "Entering the gallery",
  "stat-sheet": "Stat sheet",
  "info-box": "Gallery access",
  "random-table": "Relay signals",
} satisfies Record<BuiltInBlockKind, string>;

const directives = {
  "read-aloud": [".note-rich-opening.note-rich-read-aloud"],
  "stat-sheet": [
    ".note-rich-opening.note-rich-stat-sheet",
    ".note-rich-stat-sheet .note-field-value",
  ],
  "info-box": [".note-rich-opening.note-rich-info-box", ".note-rich-info-box .note-field-value"],
  "random-table": ["[data-random-table]", "[data-random-table-form]"],
  "note-embed": [
    '.note-embed[aria-label="Summary"] .summary',
    '.note-embed[aria-label="Linked block"] .passage',
  ],
  "npc-stat-block": [".note-directive-npc-stat-block .note-directive-label"],
  callout: [".note-directive-callout .note-directive-label"],
  timeline: [".note-directive-timeline .note-directive-label"],
} satisfies Record<Directive["kind"], readonly string[]>;

const projectedBlocks = {
  heading: [".cm-line.note-heading"],
  "list-item": [".note-bullet-line", ".note-list-marker", ".note-task-complete"],
} satisfies Record<BlockSpan["kind"], readonly string[]>;

async function expectCatalogFixtures(editor: HTMLElement) {
  for (const label of Object.values(builtInBlocks)) {
    await expect(within(editor).getByText(label, { exact: true })).toBeVisible();
  }

  for (const selector of [
    ...Object.values(directives).flat(),
    ...Object.values(projectedBlocks).flat(),
  ]) {
    const fixture = editor.querySelector(selector);

    if (!fixture) throw new Error(`Missing rendered block fixture ${selector}`);
    await expect(fixture).toBeVisible();
  }
}

function blockCatalogSweep(width: number): Story {
  return {
    beforeEach: () => setViewport(width, 3800),
    play: async ({ canvas, userEvent }) => {
      const rail = canvas.queryByRole("button", { name: "Notes rail" });

      if (rail?.getAttribute("aria-expanded") === "false") await userEvent.click(rail);
      await userEvent.click(await canvas.findByRole("button", { name: "Block catalog" }));
      const editor = await canvas.findByRole("textbox", { name: "Campaign note" });

      await expect(
        await canvas.findByText("The crew checks the gallery.", {
          selector: ".passage p",
        }),
      ).toBeVisible();
      await expectCatalogFixtures(editor);

      if (import.meta.env.MODE !== "test") return;

      const { clickVisualRow, editableRows, expectCaretOn, walkVisualRows } =
        await import("../../../test/writing-caret");

      const rows = editableRows(editor);
      await expect(
        rows.filter(({ text }) => text.includes("The watch officer logs the signal")).length,
      ).toBeGreaterThan(1);
      await expect(rows.some(({ text }) => text === "")).toBe(true);

      for (const row of rows) {
        await clickVisualRow(row);
        await expectCaretOn(editor, row, "Click");
      }

      await clickVisualRow(rows[0]);
      await walkVisualRows(editor, rows, 0, "Down");
      await walkVisualRows(editor, rows, rows.length - 1, "Up");
    },
  };
}

export const NarrowBlockCatalog = blockCatalogSweep(620);
export const WideBlockCatalog = blockCatalogSweep(1280);

const longNoteTitle =
  "Relay inventory for the maintenance crew and watch officers assigned to Glass Station after the last shuttle departs";

const longFieldLabel =
  "Emergency exit during decompression and after the platform loses its main power";

const longFieldValue =
  "Service corridor beyond the observation wing and down the stairs beside the abandoned freight lift";

const wrappedBlocksWorkspace = () =>
  glassStationWorkspaceFromNotes(
    new Map([
      [
        `Notes/${longNoteTitle}.md`,
        [
          pfmMarker,
          "",
          "The relay is quiet.",
          "",
          `:::StatSheet[${longNoteTitle}]`,
          "",
          "- *Deck:* 02",
          "",
          ":::",
          "",
          ":::InfoBox[Gallery access]",
          "",
          `- *${longFieldLabel}:* [${longFieldValue}](https://example.test/corridor)`,
          "- *Power:* Emergency only",
          "",
          ":::",
        ].join("\n"),
      ],
    ]),
  );

export const WrappedFieldValue: Story = {
  args: { workspace: wrappedBlocksWorkspace() },
  beforeEach: () => setViewport(900, 1400),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: longNoteTitle }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });

    const value = await canvas.findByText(longFieldValue, {
      selector: ".note-field-value .note-link",
    });

    if (import.meta.env.MODE !== "test") return;

    const { clickAtViewportPoint, editableRows, expectCaretOn, pressArrow } =
      await import("../../../test/writing-caret");

    const rows = editableRows(editor).filter(({ text }) => text.includes(longFieldLabel));
    await expect(rows.length).toBeGreaterThan(1);

    value.scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.selectNodeContents(value);
    const first = range.getClientRects()[0];

    await clickAtViewportPoint(first.left + 8, (first.top + first.bottom) / 2);
    await expectCaretOn(editor, rows[0], "Click field value");
    await pressArrow("Down");
    await expectCaretOn(editor, rows[1], "Down within field value");
    await expect(value.contains(getSelection()?.focusNode ?? null)).toBe(true);
  },
};

export const ExpandedWrappedStatTitle: Story = {
  args: { workspace: wrappedBlocksWorkspace() },
  beforeEach: () => setViewport(900, 1400),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: longNoteTitle }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await userEvent.click(
      await canvas.findByText("Stat sheet", { selector: ".note-directive-label" }),
    );
    await expect(
      await within(editor).findByText(longNoteTitle, { selector: ".note-directive-label" }),
    ).toBeVisible();

    if (import.meta.env.MODE !== "test") return;

    const { clickVisualRow, editableRows, expectCaretOn, pressArrow } =
      await import("../../../test/writing-caret");

    const rows = editableRows(editor).filter(({ text }) => text === longNoteTitle);
    await expect(rows.length).toBeGreaterThan(1);
    await clickVisualRow(rows[1]);
    await expectCaretOn(editor, rows[1], "Click wrapped title");
    await pressArrow("Up");
    await expectCaretOn(editor, rows[0], "Up within the expanded title");
  },
};
