import * as v from "valibot";
import {
  notePath,
  type DraftChanges,
  type NotePath,
  type WorkspaceHandle,
} from "../../workspace/campaign-workspace";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor } from "storybook/test";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import {
  commandClick,
  editorScroller,
  primaryModifier,
  readingShortcut,
  setViewport,
} from "../../../test/writing-screen";
import WritingScreen from "../../writing/WritingScreen.svelte";

const meta = {
  title: "Campaign/Search Notes",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const SearchFromCompactRail: Story = {
  beforeEach: () => setViewport(700),
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole("button", { name: "Notes rail", expanded: false });
    await userEvent.click(toggle);
    await expect(await canvas.findByRole("dialog", { name: "Notes rail" })).toBeVisible();

    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}o{/${mod}}`);
    const search = await canvas.findByRole("combobox", { name: "Search Notes" });
    await expect(search).toHaveFocus();
    await expect(canvas.queryByRole("dialog", { name: "Notes rail" })).toBeNull();

    await userEvent.keyboard("{Escape}");
    await expect(toggle).toHaveFocus();
  },
};

export const SearchFromWriting: Story = {
  beforeEach: () => setViewport(1080, 360),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await userEvent.keyboard("Draft ");
    await userEvent.keyboard(
      "{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Shift}",
    );
    await waitFor(() => expect(getSelection()?.toString()).toBe("Draft"));
    const scroller = editorScroller(editor);
    const top = scroller.scrollTop;

    const mod = primaryModifier();
    const shortcut = `{${mod}>}o{/${mod}}`;
    await userEvent.keyboard(shortcut);
    const search = await canvas.findByRole("combobox", { name: "Search Notes" });
    await expect(search).toHaveFocus();
    await expect(search).toHaveAttribute("placeholder", "search everything...");
    await expect(canvas.queryByRole("listbox")).toBeNull();
    const dialog = canvas.getByRole("dialog", { name: "Search Notes" });
    const documentPane = editor.closest(".reading-pane");
    await expect(dialog.getBoundingClientRect().left).toBe(
      documentPane?.getBoundingClientRect().left,
    );

    await userEvent.keyboard(`{${mod}>}0{/${mod}}`);
    await expect(search).toHaveFocus();
    await userEvent.keyboard("relay");
    const titles = await canvas.findByRole("group", { name: "Notes" });
    const text = await canvas.findByRole("group", { name: "content" });
    await waitFor(async () => {
      await expect(titles).toBeVisible();
      await expect(text).toBeVisible();
    });
    await userEvent.keyboard("{Home}");
    await expect(search).toHaveProperty("selectionStart", 0);
    await userEvent.keyboard("{End}");
    await expect(search).toHaveProperty("selectionStart", 5);
    await userEvent.keyboard("{ArrowDown}");
    await expect(canvas.getByRole("option", { selected: true })).toHaveAttribute(
      "aria-keyshortcuts",
      `${mod}+2`,
    );

    await userEvent.keyboard(shortcut);
    await expect(editor).toHaveFocus();
    await expect(getSelection()?.toString()).toBe("Draft");
    await expect(scroller.scrollTop).toBe(top);
    await expect(canvas.getAllByRole("tab")).toHaveLength(1);

    await userEvent.keyboard(shortcut);
    const reopened = await canvas.findByRole("dialog", { name: "Search Notes" });
    const bounds = reopened.getBoundingClientRect();
    const clientX = bounds.right - 8;
    const clientY = bounds.bottom - 20;
    const target = document.elementFromPoint(clientX, clientY);

    if (!target) throw new Error("Missing search backdrop");

    await userEvent.pointer({ keys: "[MouseLeft]", target, coords: { clientX, clientY } });
    await waitFor(() => expect(editor).toHaveFocus());
  },
};

export const JumpToContentInEditAndRead: Story = {
  beforeEach: () => setViewport(1080, 360),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const mod = primaryModifier();
    const shortcut = `{${mod}>}o{/${mod}}`;
    await userEvent.keyboard(shortcut);
    await userEvent.keyboard("relay record 008");
    const content = await canvas.findByRole("group", { name: "content" });
    await expect(content.querySelector(".excerpt")).toHaveTextContent("Relay Record 008");
    await userEvent.keyboard(`{${mod}>}1{/${mod}}`);

    const destination = await canvas.findByRole("tab", {
      name: "Signal at Glass Station",
      selected: true,
    });

    const panel = document.getElementById(destination.getAttribute("aria-controls") ?? "");
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await expect(editor).toHaveFocus();

    const isInViewport = (target: Element | null | undefined, viewport: HTMLElement) => {
      const match = target?.getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();

      return match && match.top >= bounds.top && match.bottom <= bounds.bottom;
    };

    await waitFor(async () => {
      const heading = Array.from(editor.querySelectorAll(".cm-line")).find(
        (line) => line.textContent === "Relay Record 008",
      );

      await expect(isInViewport(heading, editorScroller(editor))).toBe(true);
    });

    await userEvent.keyboard(readingShortcut());
    const preview = await canvas.findByRole("article", { name: "Note preview" });
    const viewport = preview.parentElement;

    if (!viewport) throw new Error("Missing reader scroll container");

    viewport.scrollTop = 0;
    await userEvent.keyboard(shortcut);
    await userEvent.keyboard("relay record 008");

    const result = await canvas.findByRole("option", {
      name: /Signal at Glass Station.*Relay Record 008/i,
    });

    await userEvent.click(result);
    await expect(viewport).toHaveFocus();
    await expect(canvas.getAllByRole("tab")).toHaveLength(2);
    await waitFor(async () => {
      const heading = Array.from(panel?.querySelectorAll("h2") ?? []).find(
        (line) => line.textContent === "Relay Record 008",
      );

      await expect(isInViewport(heading, viewport)).toBe(true);
    });
  },
};

const restoringWorkspace = glassStationWorkspace();
const restoringPath = v.parse(notePath, "Sessions/Signal Under Glass.md");
let releaseRestore: () => void;

export const DismissDuringTabRestore: Story = {
  args: {
    initialTabLayout: {
      active: { kind: "note", path: restoringPath },
      tabs: [{ kind: "note", path: restoringPath }],
    },
    workspace: {
      ...restoringWorkspace,
      async openDraft(handle: WorkspaceHandle, path: NotePath) {
        await new Promise<void>((resolve) => (releaseRestore = resolve));

        return restoringWorkspace.openDraft(handle, path);
      },
    },
  },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("tab", { name: "Signal Under Glass", selected: true });
    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}o{/${mod}}`);
    await canvas.findByRole("combobox", { name: "Search Notes" });
    await userEvent.keyboard("{Escape}");
    releaseRestore();
    await expect(await canvas.findByRole("textbox", { name: "Campaign note" })).toBeVisible();
  },
};

const draftWorkspace = glassStationWorkspace();
let saveGate: Promise<void>;
let releaseSave: () => void;

export const SearchUnsavedForegroundAndBackground: Story = {
  args: {
    workspace: {
      ...draftWorkspace,
      async saveDraft(draft: DraftChanges) {
        await saveGate;

        return draftWorkspace.saveDraft(draft);
      },
    },
  },
  beforeEach: async () => {
    saveGate = new Promise((resolve) => (releaseSave = resolve));
    await setViewport(1080);

    return releaseSave;
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const first = await canvas.findByRole("textbox", { name: "Campaign note" });
    first.focus();
    await userEvent.keyboard("xylophonic ");
    await commandClick(await canvas.findByRole("link", { name: "Gallery observation glass" }));
    await canvas.findByRole("tab", { name: "The Relay Gallery", selected: true });
    await userEvent.keyboard("fluorescent ");

    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}o{/${mod}}`);
    await userEvent.keyboard("fluorescent");
    await waitFor(() =>
      expect(canvas.getByRole("option", { name: /The Relay Gallery.*fluorescent/i })).toBeVisible(),
    );

    await userEvent.clear(canvas.getByRole("combobox", { name: "Search Notes" }));
    await userEvent.keyboard("xylophonic");
    await waitFor(() =>
      expect(canvas.getByRole("option", { name: /Signal Under Glass.*xylophonic/i })).toBeVisible(),
    );
    await userEvent.keyboard("{Escape}");
    await expect(
      canvas.getByRole("tab", { name: "The Relay Gallery", selected: true }),
    ).toBeVisible();
  },
};
