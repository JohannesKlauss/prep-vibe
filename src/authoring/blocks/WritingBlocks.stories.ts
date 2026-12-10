import { EditorView } from "@codemirror/view";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor, within } from "storybook/test";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import { selectionIsPainted } from "../../../test/selection-paint";
import {
  commandClick,
  editorScroller,
  primaryModifier,
  readingShortcut,
  selectNodeText,
  setViewport,
} from "../../../test/writing-screen";
import WritingScreen from "../../writing/WritingScreen.svelte";

const meta = {
  title: "Campaign/Writing Blocks",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

function textEdge(element: HTMLElement, end = false) {
  const { left, right, top, bottom } = element.getBoundingClientRect();

  return { clientX: end ? right - 1 : left + 1, clientY: (top + bottom) / 2 };
}

function revealEditorText(view: EditorView, text: string, find: () => HTMLElement) {
  const offset = view.state.sliceDoc().indexOf(text);

  if (offset < 0) throw new Error(`Missing editor text: ${text}`);

  view.dispatch({ effects: EditorView.scrollIntoView(offset, { y: "center" }) });

  return waitFor(async () => {
    const element = find();
    const bounds = element.getBoundingClientRect();
    const viewport = view.scrollDOM.getBoundingClientRect();

    await expect(bounds.top).toBeGreaterThanOrEqual(viewport.top);
    await expect(bounds.bottom).toBeLessThanOrEqual(viewport.bottom);

    return element;
  });
}

export const BlockCatalog: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Block catalog" }));
    await canvas.findByRole("textbox", { name: "Campaign note" });
    const check = () => canvas.getAllByRole("checkbox", { name: "Task completed" })[0];
    const mod = primaryModifier();

    await expect(canvas.getByRole("heading", { name: "Wants and requests" })).toBeVisible();
    await expect(
      canvas.getByRole("heading", { name: /^Entering the gallery$/ }),
    ).toBeInTheDocument();
    await expect(canvas.getByText("1 brass maintenance key")).toBeInTheDocument();
    await userEvent.click(check());
    await expect(check()).toBeChecked();
    await expect(canvas.getByText("Wants someone to witness the last broadcast.")).toHaveClass(
      "note-task-complete",
    );
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(check()).not.toBeChecked();

    const title = canvas.getByText("Entering the gallery", { selector: ".note-directive-label" });
    await userEvent.pointer({ keys: "[MouseLeft]", target: title, coords: textEdge(title, true) });
    await userEvent.keyboard("{Backspace}");

    const shortened = canvas.getByText("Entering the galler", {
      selector: ".note-directive-label",
    });

    selectNodeText(shortened.firstChild, 0, "Entering the galler".length);
    await userEvent.keyboard("Gallery *arrival* \\]");

    const passage = canvas.getByText("Blue status lamps flicker in the observation glass.", {
      selector: ".cm-line",
    });

    await userEvent.click(passage);
    selectNodeText(passage.firstChild, 0, 4);
    await userEvent.keyboard("Green");

    const formattedTitle = canvas.getByRole("heading", { name: "Gallery arrival ]" });
    await expect(formattedTitle.querySelector("strong")).toHaveTextContent("arrival");

    const combat = canvas.getByText("45", { selector: ".note-field-value" });
    await userEvent.click(combat);
    selectNodeText(combat.firstChild, 0, 2);
    await userEvent.keyboard("50");

    await userEvent.keyboard(readingShortcut());
    const preview = await canvas.findByRole("article", { name: "Note preview" });
    const readTitle = canvas.getByRole("heading", { name: "Gallery arrival ]" });
    await expect(readTitle.querySelector("strong")).toHaveTextContent("arrival");
    await expect(preview).toHaveTextContent("Green status lamps flicker in the observation glass.");
    await expect(preview.querySelector(".note-rich-read-aloud .note-rich-body p")).toHaveStyle({
      fontStyle: "italic",
    });
    await expect(canvas.getByRole("heading", { name: "Stat sheet" })).toBeVisible();
    await expect(
      [...preview.querySelectorAll(".note-stats dd")].map((value) => value.textContent?.trim()),
    ).toEqual(["50", "65", "2", "Arc probe (1d10 damage)"]);
    await expect(check()).not.toBeChecked();
    await userEvent.click(check());
    await expect(check()).toBeChecked();
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(check()).not.toBeChecked();
    await userEvent.click(check());
    await expect(check()).toBeChecked();
    await userEvent.click(canvas.getByRole("button", { name: "Signal Under Glass" }));
    await userEvent.click(canvas.getByRole("button", { name: "Block catalog" }));
    await expect(check()).toBeChecked();
    await expect(
      await canvas.findByText("Green status lamps flicker in the observation glass."),
    ).toBeInTheDocument();
  },
};

export const ReadTasksAcrossTabs: Story = {
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Block catalog" }));
    await userEvent.keyboard(readingShortcut());
    const check = () => canvas.getAllByRole("checkbox", { name: "Task completed" })[0];
    await userEvent.click(check());
    await expect(check()).toBeChecked();
    await commandClick(await canvas.findByRole("link", { name: "Station Command" }));
    await expect(
      await canvas.findByRole("tab", { name: "Station Command", selected: true }),
    ).toBeVisible();
    await userEvent.keyboard(readingShortcut());
    await userEvent.click(canvas.getByRole("tab", { name: "Block catalog" }));
    await expect(canvas.getByRole("button", { name: "Rename Block catalog" })).toBeVisible();
    await expect(check()).toBeChecked();
    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(check()).not.toBeChecked();
  },
};

export const CompactBlocksInDaylight: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: async () => {
    await setViewport(360, 800);
    document.documentElement.dataset.palette = "daylight";

    return () => {
      delete document.documentElement.dataset.palette;
    };
  },
  play: async ({ canvas, userEvent }) => {
    const rail = await canvas.findByRole("button", { name: "Notes rail" });
    await userEvent.click(rail);
    await userEvent.click(canvas.getByRole("button", { name: "Block catalog" }));
    const panel = await canvas.findByRole("tabpanel", { name: "Block catalog" });
    const note = within(panel);
    const editor = await note.findByRole("textbox", { name: "Campaign note" });
    const view = EditorView.findFromDOM(editor)!;
    // Let CodeMirror measure and render the virtualized end of the document.
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.length, { y: "end" }) });

    const deck = await note.findByText("Deck:", { selector: ".note-field-label" });
    const deckValue = note.getByText("02", { selector: ".note-field-value" });
    const heading = note.getByRole("heading", { name: /^Gallery access$/ });
    const addField = note.getByRole("button", { name: "Add field to Gallery access" });
    const headingBounds = heading.getBoundingClientRect();
    const actionBounds = addField.getBoundingClientRect();
    await expect(actionBounds.top).toBeGreaterThanOrEqual(headingBounds.top);
    await expect(actionBounds.bottom).toBeLessThanOrEqual(headingBounds.bottom);
    await expect(headingBounds.right - actionBounds.right).toBeCloseTo(16);
    await expect(addField).toHaveStyle({ borderTopWidth: "0px", textDecorationLine: "underline" });
    await expect(deck.getBoundingClientRect().height).toBeLessThan(22);
    await expect(
      deckValue.getBoundingClientRect().left - deck.getBoundingClientRect().right,
    ).toBeLessThanOrEqual(10);

    await userEvent.keyboard(readingShortcut());

    const box = await canvas.findByRole("complementary", { name: /^Gallery access$/ });

    const link = await within(box).findByRole("link", {
      name: "Service corridor beyond the observation wing",
    });

    await expect(link).toHaveAttribute("data-note-path", "Rooms/The Relay Gallery.md");
    const linkBounds = link.getBoundingClientRect();
    const boxBounds = box.getBoundingClientRect();
    await expect(linkBounds.right).toBeLessThan(boxBounds.right);
    await expect(linkBounds.height).toBeGreaterThan(20);
    await expect(box).toHaveStyle({ borderInlineStartWidth: "0px" });

    await userEvent.click(rail);
    await userEvent.click(canvas.getByRole("button", { name: "Block source fallbacks" }));
    await userEvent.keyboard(readingShortcut());
    const preview = await canvas.findByRole("article", { name: "Note preview" });
    await expect(preview.querySelector(".note-rich-stat-sheet ul")).toHaveTextContent("Instinct:");
    await expect(preview).toHaveTextContent(":::ReadAloud[Unclosed passage]");
    await expect(preview).toHaveTextContent("The crew can still read this.");
    await expect(canvas.getByRole("heading", { name: "Relay hazard" })).toBeInTheDocument();
    await expect(canvas.getByRole("heading", { name: "Mara" })).toBeInTheDocument();
    await expect(canvas.getByRole("heading", { name: "Shift change" })).toBeInTheDocument();
  },
};

export const TabThroughStatValues: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Block catalog" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const scroller = editorScroller(editor);
    scroller.scrollTop = scroller.scrollHeight / 2;

    const combat = await canvas.findByText("45", { selector: ".note-field-value" });
    editor.focus();
    selectNodeText(combat.firstChild, 0, 0);
    await userEvent.keyboard("{Tab}");
    await expect(getSelection()?.toString()).toBe("65");
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    await expect(getSelection()?.toString()).toBe("45");

    const instinct = canvas.getByText("65", { selector: ".note-field-value" });
    selectNodeText(instinct.firstChild, 1, 1);
    await userEvent.keyboard("{Tab}");
    await expect(canvas.queryByText("65", { selector: ".note-field-value" })).toBeVisible();
    await expect(getSelection()?.toString()).toBe("2");

    const hits = canvas.getByText("2", { selector: ".note-field-value" });
    selectNodeText(hits.firstChild, 1, 1);
    await userEvent.keyboard(" {Tab}");
    await expect(getSelection()?.toString()).toBe("Arc probe (1d10 damage)");
    await userEvent.keyboard("{Tab}");
    await expect(editor).not.toHaveFocus();
  },
};

export const AddReferenceFields: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Block catalog" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const scroller = editorScroller(editor);
    scroller.scrollTop = scroller.scrollHeight;

    await userEvent.click(
      await canvas.findByRole("button", { name: "Add field to Block catalog" }),
    );
    await expect(getSelection()?.toString()).toBe("Field");
    await userEvent.keyboard("Armor{Tab}");
    await expect(getSelection()?.toString()).toBe("Value");
    await userEvent.keyboard("3");
    await expect(canvas.getByText("3", { selector: ".note-field-value" })).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Add field to Gallery access" }));
    await expect(getSelection()?.toString()).toBe("Field");
    await userEvent.keyboard("Air{Tab}");
    await expect(getSelection()?.toString()).toBe("Value");
    await userEvent.keyboard("Thin");
    const airLabel = canvas.getByText("Air:", { selector: ".note-field-label" });
    const airValue = canvas.getByText("Thin", { selector: ".note-field-value" });
    await expect(airValue).toBeVisible();
    await expect(
      Math.abs(airValue.getBoundingClientRect().top - airLabel.getBoundingClientRect().top),
    ).toBeLessThan(3);

    const deck = await canvas.findByText("02", { selector: ".note-field-value" });
    editor.focus();
    selectNodeText(deck.firstChild, 2, 2);
    await userEvent.keyboard("{Enter}");
    await expect(getSelection()?.toString()).toBe("Field");
    await userEvent.keyboard("Level{Tab}Lower");

    await userEvent.keyboard(readingShortcut());
    const preview = await canvas.findByRole("article", { name: "Note preview" });
    await expect(preview.querySelector(".note-rich-stat-sheet dl")).toHaveTextContent("Armor: 3");
    await expect(
      [...preview.querySelectorAll(".note-rich-info-box dt")].map((label) =>
        label.textContent?.trim(),
      ),
    ).toEqual(["Deck:", "Level:", "Emergency exit during decompression:", "Power:", "Air:"]);
    await expect(preview.querySelector(".note-rich-info-box dl")).toHaveTextContent("Level: Lower");
    await expect(preview.querySelector(".note-rich-info-box dl")).toHaveTextContent("Air: Thin");
    await expect(canvas.queryByRole("button", { name: /Add field to/ })).toBeNull();
  },
};

export const EditReferenceText: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Block catalog" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const view = EditorView.findFromDOM(editor)!;
    const weaponText = "Arc probe (1d10 damage)";

    const weapon = await revealEditorText(view, weaponText, () =>
      canvas.getByText(weaponText, { selector: ".note-field-value" }),
    );

    await userEvent.pointer({ keys: "[MouseLeft]", target: weapon, coords: textEdge(weapon) });
    const wordModifier = navigator.platform.includes("Mac") ? "Alt" : "Control";
    await userEvent.keyboard(`{${wordModifier}>}{Shift>}{ArrowRight}{/Shift}{/${wordModifier}}`);
    await expect(getSelection()?.toString()).toBe("Arc");
    selectNodeText(weapon.firstChild, 3, 3);
    await userEvent.keyboard(`{${wordModifier}>}{Shift>}{ArrowLeft}{/Shift}{/${wordModifier}}`);
    await expect(getSelection()?.toString()).toBe("Arc");

    const source = view.state.sliceDoc();
    const field = canvas.getByText("Weapon:", { selector: ".note-field-label" });
    selectNodeText(weapon.firstChild, 0, 0);
    await userEvent.keyboard("{Backspace}");
    await expect(view.state.sliceDoc()).toBe(source);
    selectNodeText(field.firstChild, "Weapon".length, "Weapon".length);
    await userEvent.keyboard("{Delete}");
    await expect(view.state.sliceDoc()).toBe(source);
    selectNodeText(weapon.firstChild, 0, 0);
    await userEvent.keyboard("{ArrowLeft}");
    const labelEnd = view.posAtDOM(field, field.childNodes.length) - 1;
    await expect(view.state.selection.main.head).toBe(labelEnd);
    await waitFor(async () => {
      const caret = view.dom.querySelector(".cm-cursor-primary")!;
      await expect(caret).toBeVisible();
      await expect(
        Math.abs(caret.getBoundingClientRect().left - view.coordsForChar(labelEnd)!.left),
      ).toBeLessThan(3);
    });

    await userEvent.pointer({ keys: "[MouseLeft]", target: field, coords: textEdge(field) });
    await userEvent.keyboard("X");
    await expect(canvas.getByText("XWeapon:", { selector: ".note-field-label" })).toBeVisible();

    const value = canvas.getByText(weaponText, { selector: ".note-field-value" });
    await userEvent.pointer({
      keys: "[MouseLeft][MouseLeft][MouseLeft]",
      target: value,
      coords: textEdge(value),
    });
    await expect(getSelection()?.toString()).toBe(weaponText);
    await waitFor(async () => {
      const { left, right } = value.getBoundingClientRect();

      const highlights = [...view.dom.querySelectorAll(".cm-selectionBackground")];

      await expect(highlights).not.toHaveLength(0);

      for (const highlight of highlights) {
        const bounds = highlight.getBoundingClientRect();
        await expect(bounds.left).toBeGreaterThanOrEqual(left - 1);
        await expect(bounds.right).toBeLessThanOrEqual(right + 1);
      }
    });

    if (import.meta.env.MODE === "test") {
      await expect(await selectionIsPainted(value)).toBe(true);
    }

    const linkText = "Service corridor beyond the observation wing";

    const link = await revealEditorText(view, linkText, () =>
      canvas.getByText(linkText, { selector: ".note-field-value .note-link" }),
    );

    const renamed = view.state.sliceDoc();
    selectNodeText(link.firstChild, 0, 0);
    await userEvent.keyboard("{Backspace}");
    await expect(view.state.sliceDoc()).toBe(renamed);
  },
};
