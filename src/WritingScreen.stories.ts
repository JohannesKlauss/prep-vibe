import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fn, mocked, waitFor } from "storybook/test";
import * as v from "valibot";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import { selectionIsPainted } from "../test/selection-paint";
import { revision, type CampaignWorkspace, type NewNoteRequest } from "./campaign-workspace";
import WritingScreen from "./WritingScreen.svelte";
import { pfmMarker } from "./note-protection";

const meta = {
  title: "Campaign/Writing Screen",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

async function setViewport(width: number, height = 800) {
  if (import.meta.env.MODE === "test") {
    const { page } = await import("vitest/browser");
    await page.viewport(width, height);
  }
}

function primaryModifier() {
  return navigator.platform.includes("Mac") ? "Meta" : "Control";
}

function selectNodeText(text: Node | null, anchor: number, focus: number) {
  if (!text) {
    throw new Error("Missing selectable text.");
  }

  getSelection()?.setBaseAndExtent(text, anchor, text, focus);
}

function textEdge(element: HTMLElement, end = false) {
  const { left, right, top, bottom } = element.getBoundingClientRect();

  return { clientX: end ? right - 1 : left + 1, clientY: (top + bottom) / 2 };
}

function editorScroller(editor: HTMLElement) {
  const scroller = editor.closest<HTMLElement>(".cm-scroller");

  if (!scroller) {
    throw new Error("Missing editor scroller.");
  }

  return scroller;
}

function keyboardCommand(key: string) {
  return async (invokeCommand: () => void) => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.altKey && event.key === key) {
        event.preventDefault();
        invokeCommand();
      }
    };

    window.addEventListener("keydown", shortcut);

    return () => window.removeEventListener("keydown", shortcut);
  };
}

export const Wide: Story = {
  args: {
    subscribeToOpenFolder: keyboardCommand("o"),
    subscribeToToggleRail: keyboardCommand("r"),
    workspace: {
      ...glassStationWorkspace(),
      chooseAndOpen: fn(async () => {
        document.querySelector("main")?.focus();

        return Result.succeed(Option.none());
      }),
    },
  },
  beforeEach: () => setViewport(1280),
  play: async ({ args, canvas, userEvent }) => {
    const note = await canvas.findByRole("button", { name: "Signal at Glass Station" });
    note.focus();
    await userEvent.keyboard("{Enter}");
    await expect(
      await canvas.findByRole("heading", { name: "Signal at Glass Station" }),
    ).toBeVisible();

    await userEvent.keyboard("{Alt>}o{/Alt}");
    await expect(args.workspace.chooseAndOpen).toHaveBeenCalledOnce();
    await expect(note).toHaveFocus();
    await expect(note).toHaveAttribute("aria-current", "true");

    await userEvent.keyboard("{Alt>}r{/Alt}");
    await expect(canvas.queryByRole("navigation", { name: "Campaign notes" })).toBeNull();
    await expect(canvas.getByRole("main")).toHaveFocus();
    await userEvent.keyboard("{Alt>}r{/Alt}");
    await expect(canvas.getByRole("navigation", { name: "Campaign notes" })).toBeVisible();
  },
};

export const Compact: Story = {
  beforeEach: () => setViewport(700),
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole("button", { name: "Notes rail" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.queryByRole("navigation", { name: "Campaign notes" })).toBeNull();

    toggle.focus();
    await userEvent.keyboard("{Enter}{Tab}");
    const rail = canvas.getByRole("navigation", { name: "Campaign notes" });
    const firstNote = rail.getElementsByTagName("button")[0];
    await expect(rail).toBeVisible();
    await expect(firstNote).toHaveFocus();

    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}n{/${mod}}`);
    await expect(await canvas.findByRole("textbox", { name: "Title" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("dialog", { name: "New Note" })).toBeNull();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(firstNote).toHaveFocus();

    await userEvent.keyboard("{End}{ArrowUp}{Enter}");
    await expect(
      await canvas.findByRole("heading", { name: "Signal at Glass Station" }),
    ).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(canvas.getByRole("textbox", { name: "Campaign note" })).toHaveFocus();
  },
};

export const LostFolder: Story = {
  args: {
    workspace: glassStationWorkspace(
      Result.fail({ kind: "folder-unavailable", message: "The last campaign is unavailable." }),
    ),
  },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "The last campaign is unavailable.",
    );
    await userEvent.click(canvas.getByRole("button", { name: "Choose Folder…" }));
    await expect(
      await canvas.findByRole("button", { name: "Signal at Glass Station" }),
    ).toBeVisible();
  },
};

const emptyCampaignWorkspace = glassStationWorkspace();

export const CreateFirstNote: Story = {
  args: {
    subscribeToNewNote: keyboardCommand("n"),
    workspace: {
      ...emptyCampaignWorkspace,
      async openLast() {
        return Result.succeed(Option.none());
      },
      async chooseAndOpen() {
        const restored = await emptyCampaignWorkspace.openLast();

        return Result.isSuccess(restored) && Option.isSome(restored.value)
          ? Result.succeed(Option.some({ ...restored.value.value, notes: [] }))
          : restored;
      },
      createNote: fn<CampaignWorkspace["createNote"]>(),
    },
  },
  beforeEach: () => setViewport(1280),
  play: async ({ args, canvas, userEvent }) => {
    const createNote = mocked(args.workspace.createNote);
    createNote.mockImplementationOnce(async () =>
      Result.fail({ kind: "write-failed", message: "The Notes folder is read-only." }),
    );
    createNote.mockImplementation((request: NewNoteRequest) =>
      emptyCampaignWorkspace.createNote(request),
    );

    await userEvent.click(await canvas.findByRole("button", { name: "Open Campaign Folder…" }));
    await expect(await canvas.findByRole("heading", { name: "No notes yet" })).toBeVisible();
    const shortcuts = canvas.getByRole("list", { name: "Active shortcuts" });
    const mod = primaryModifier();
    await expect(shortcuts).toHaveTextContent(mod === "Meta" ? "⌘N" : "Ctrl+N");
    await expect(shortcuts).toHaveTextContent("New Note");
    await expect(canvas.queryByRole("button", { name: "New Note…" })).toBeNull();
    await userEvent.keyboard(`{${mod}>}n{/${mod}}`);
    const title = await canvas.findByRole("textbox", { name: "Title" });
    await expect(title).toHaveFocus();
    const dialog = canvas.getByRole("dialog", { name: "New Note" });
    const bounds = dialog.getBoundingClientRect();
    await expect(Math.abs(bounds.left + bounds.right - window.innerWidth)).toBeLessThan(2);
    await expect(Math.abs(bounds.top + bounds.bottom - window.innerHeight)).toBeLessThan(2);
    await expect(canvas.queryByRole("button", { name: /^Create/ })).toBeNull();
    await userEvent.keyboard("Invalid/title");
    await expect(canvas.getByRole("alert")).toHaveTextContent("without slashes");
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getByRole("main")).toHaveFocus();
    await expect(createNote).not.toHaveBeenCalled();

    await userEvent.keyboard(`{${mod}>}n{/${mod}}`);
    await userEvent.keyboard("Opening Scene{Enter}");
    await expect(await canvas.findByRole("alert")).toHaveTextContent("read-only");
    await expect(canvas.getByRole("textbox", { name: "Title" })).toHaveValue("Opening Scene");
    await userEvent.keyboard("{Enter}");
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await expect(editor).toHaveFocus();
    await expect(canvas.getByRole("button", { name: "Opening Scene" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await expect(createNote.mock.calls[0]?.[0]).toEqual(createNote.mock.calls[1]?.[0]);
    await userEvent.keyboard("The crew arrives.");
    await expect(canvas.getByRole("heading", { name: "Opening Scene" })).toBeVisible();
    await expect(canvas.getByText("The crew arrives.")).toBeVisible();

    await userEvent.keyboard("{Alt>}n{/Alt}");
    await expect(await canvas.findByRole("dialog", { name: "New Note" })).toBeVisible();
    await userEvent.keyboard("Opening Scene");
    await expect(canvas.getByRole("alert")).toHaveTextContent("Notes/Opening Scene.md");
    await expect(canvas.queryByRole("button", { name: /^Create/ })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect(editor).toHaveFocus();
  },
};

const readableWorkspace = glassStationWorkspace();
const noteUnavailable = "That note is unavailable.";

export const ReadErrorWhileScrolled: Story = {
  args: {
    workspace: {
      ...readableWorkspace,
      async openDraft(workspace, path) {
        return path === "Rooms/The Relay Gallery.md"
          ? Result.fail({ kind: "note-unavailable", message: noteUnavailable })
          : readableWorkspace.openDraft(workspace, path);
      },
    } satisfies CampaignWorkspace,
  },
  beforeEach: () => setViewport(700, 500),
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole("button", { name: "Notes rail" });
    await userEvent.click(toggle);
    await userEvent.click(canvas.getByRole("button", { name: "Signal at Glass Station" }));
    await canvas.findByRole("heading", { name: "Signal at Glass Station" });

    const documentPane = canvas.getByRole("main").querySelector(".cm-scroller");

    if (!documentPane) {
      throw new Error("Missing editor scroller.");
    }

    documentPane.scrollTop = 550;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const readingPosition = documentPane.scrollTop;
    await expect(readingPosition).toBeGreaterThan(0);

    await userEvent.click(toggle);
    await userEvent.click(canvas.getByRole("button", { name: "The Relay Gallery" }));

    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent(noteUnavailable);
    const bounds = alert.getBoundingClientRect();
    await expect(bounds.top).toBeGreaterThanOrEqual(0);
    await expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight);
    await expect(documentPane.scrollTop).toBe(readingPosition);
  },
};

export const CompactRailWithFolderError: Story = {
  args: {
    subscribeToOpenFolder: keyboardCommand("o"),
    subscribeToToggleRail: keyboardCommand("r"),
    workspace: {
      ...readableWorkspace,
      async chooseAndOpen() {
        return Result.fail({ kind: "folder-unavailable", message: "That folder is unavailable." });
      },
    },
  },
  beforeEach: () => setViewport(700, 500),
  play: async ({ canvas, userEvent }) => {
    const toggle = await canvas.findByRole("button", { name: "Notes rail" });
    await userEvent.click(toggle);
    await userEvent.click(canvas.getByRole("button", { name: "Signal at Glass Station" }));
    await canvas.findByRole("heading", { name: "Signal at Glass Station" });

    await userEvent.keyboard("{Alt>}o{/Alt}");
    const retry = await canvas.findByRole("button", { name: "Choose Folder…" });
    await userEvent.click(toggle);

    const lastNote = canvas.getByRole("button", { name: "Signal at Glass Station" });
    lastNote.focus();
    await userEvent.tab();
    await expect(retry).not.toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await expect(toggle).toHaveFocus();
    retry.focus();
    await userEvent.keyboard("{Alt>}r{/Alt}");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toHaveFocus();

    await userEvent.keyboard("{Alt>}o{/Alt}");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toHaveFocus();
    await expect(retry).toBeVisible();
  },
};

export const DraftAndReopen: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    const session = await canvas.findByRole("button", { name: "Signal at Glass Station" });
    await userEvent.click(session);
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await userEvent.keyboard("Draft ");
    await userEvent.click(canvas.getByRole("button", { name: "The Relay Gallery" }));
    await canvas.findByRole("heading", { name: "The Relay Gallery" });
    await userEvent.click(session);
    await expect(await canvas.findByRole("textbox", { name: "Campaign note" })).toHaveTextContent(
      "Draft Signal at Glass Station",
    );
  },
};

const recoveryWarning = "The note was saved, but Prep Vibe couldn’t retire its recovery copy.";

export const RecoveryWarningClearsAfterSave: Story = {
  args: {
    workspace: { ...glassStationWorkspace(), saveDraft: fn() },
  },
  beforeEach: () => setViewport(1280),
  play: async ({ args, canvas, userEvent }) => {
    mocked(args.workspace.saveDraft)
      .mockResolvedValueOnce(
        Result.succeed({ revision: v.parse(revision, "a".repeat(64)), recoveryWarning }),
      )
      .mockResolvedValue(Result.succeed({ revision: v.parse(revision, "b".repeat(64)) }));

    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await userEvent.keyboard("Draft ");
    await expect(await canvas.findByText(recoveryWarning)).toBeVisible();

    await userEvent.keyboard("update ");
    await waitFor(() => expect(canvas.queryByText(recoveryWarning)).toBeNull());
  },
};

export const UnsavedDraftWhenRecoveryFails: Story = {
  args: {
    subscribeToClose: keyboardCommand("q"),
    requestExit: fn(async () => {}),
    workspace: {
      ...glassStationWorkspace(),
      async saveDraft() {
        return Result.fail({
          kind: "write-failed",
          message: "Your edits are still open.",
        });
      },
      async recoverDraft() {
        return Result.fail({ kind: "write-failed", message: "Couldn’t write a recovery copy." });
      },
    },
  },
  beforeEach: () => setViewport(1280),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await userEvent.keyboard("Draft ");

    await userEvent.click(canvas.getByRole("button", { name: "The Relay Gallery" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent("Couldn’t save changes");
    await expect(editor).toHaveTextContent("Draft Signal at Glass Station");

    editor.focus();
    await userEvent.keyboard("{Alt>}q{/Alt}");
    const keepEditing = await canvas.findByRole("button", { name: "Keep Editing" });
    await expect(keepEditing).toHaveFocus();
    await expect(args.requestExit).not.toHaveBeenCalled();
    await userEvent.click(keepEditing);
    await expect(editor).toHaveFocus();
    await expect(editor).toHaveTextContent("Draft Signal at Glass Station");

    await userEvent.keyboard("{Alt>}q{/Alt}");
    await userEvent.click(await canvas.findByRole("button", { name: "Discard Changes and Close" }));
    await expect(args.requestExit).toHaveBeenCalled();
  },
};

const compositionWorkspace = glassStationWorkspace();
const testMarker = `${pfmMarker}\n\n`;

export const ComposedUnicode: Story = {
  args: {
    workspace: {
      ...compositionWorkspace,
      async openDraft(handle, path) {
        const opened = await compositionWorkspace.readNote(handle, path);

        return Result.isSuccess(opened)
          ? Result.succeed({
              kind: "ready",
              snapshot: {
                ...opened.value,
                markdownLf: testMarker + "# A😀B",
                lineEndings: ["lf", "lf"],
              },
            })
          : opened;
      },
      saveDraft: fn(async () => Result.succeed({ revision: v.parse(revision, "b".repeat(64)) })),
    } satisfies CampaignWorkspace,
  },
  beforeEach: () => setViewport(1280),
  play: async ({ args, canvas, userEvent }) => {
    if (import.meta.env.MODE !== "test") {
      return;
    }

    const { cdp } = await import("vitest/browser");
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();

    async function selectEmoji() {
      const tree = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let node = tree.nextNode();

      while (node && node.textContent !== "A😀B") {
        node = tree.nextNode();
      }

      if (!node) {
        throw new Error("Missing editor text for composition");
      }

      getSelection()?.setBaseAndExtent(node, 3, node, 1);
      await waitFor(() => expect(getSelection()?.toString()).toBe("😀"));
    }

    await selectEmoji();

    await cdp().send("Input.imeSetComposition", {
      text: "hana",
      selectionStart: 4,
      selectionEnd: 4,
    });
    await waitFor(() => expect(editor).toHaveTextContent("AhanaB"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(args.workspace.saveDraft).not.toHaveBeenCalled();

    await cdp().send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    await waitFor(() => expect(editor).toHaveTextContent("A😀B"));
    await expect(args.workspace.saveDraft).not.toHaveBeenCalled();

    await selectEmoji();
    await cdp().send("Input.imeSetComposition", {
      text: "😁",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await cdp().send("Input.insertText", { text: "😁" });
    await waitFor(() => expect(args.workspace.saveDraft).toHaveBeenCalledOnce());
    await expect(editor).toHaveTextContent("A😁B");
    await expect(args.workspace.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        steps: [
          {
            changes: [
              {
                fromUtf16: testMarker.length + 3,
                toUtf16: testMarker.length + 5,
                insertLf: "😁",
                lineEndings: [],
              },
            ],
          },
        ],
      }),
    );
  },
};

const endingWorkspace = glassStationWorkspace();

export const GeneratedLineEndings: Story = {
  args: {
    workspace: {
      ...endingWorkspace,
      async openDraft(handle, path) {
        const opened = await endingWorkspace.readNote(handle, path);

        if (Result.isFailure(opened)) {
          return opened;
        }

        return Result.succeed({
          kind: "ready",
          snapshot: path.startsWith("Sessions/")
            ? {
                ...opened.value,
                markdownLf: testMarker + "Prior\nBeforeAfter!\nNext",
                lineEndings: ["lf", "lf", "cr", "lf"],
              }
            : { ...opened.value, markdownLf: testMarker + "Unbroken", lineEndings: ["lf", "lf"] },
        });
      },
      saveDraft: fn(async () => Result.succeed({ revision: v.parse(revision, "b".repeat(64)) })),
    } satisfies CampaignWorkspace,
  },
  beforeEach: () => setViewport(1280),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await userEvent.keyboard("{ArrowDown}{Home}" + "{ArrowRight}".repeat(6) + "{Enter}");
    await waitFor(() =>
      expect(args.workspace.saveDraft).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          steps: [
            {
              changes: [
                {
                  fromUtf16: testMarker.length + 12,
                  toUtf16: testMarker.length + 12,
                  insertLf: "\n",
                  lineEndings: ["cr"],
                },
              ],
            },
          ],
        }),
      ),
    );

    await userEvent.keyboard("{ArrowRight}".repeat(5) + "{Enter}");
    await waitFor(() =>
      expect(args.workspace.saveDraft).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          steps: [
            {
              changes: [
                {
                  fromUtf16: testMarker.length + 18,
                  toUtf16: testMarker.length + 18,
                  insertLf: "\n",
                  lineEndings: ["lf"],
                },
              ],
            },
          ],
        }),
      ),
    );

    await userEvent.click(canvas.getByRole("button", { name: "The Relay Gallery" }));
    const singleLine = await canvas.findByRole("textbox", { name: "Campaign note" });
    singleLine.focus();
    await expect(singleLine).toHaveTextContent("Unbroken");
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{Enter}");
    await waitFor(() =>
      expect(args.workspace.saveDraft).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          steps: [
            {
              changes: [
                {
                  fromUtf16: testMarker.length + 2,
                  toUtf16: testMarker.length + 2,
                  insertLf: "\n",
                  lineEndings: ["lf"],
                },
              ],
            },
          ],
        }),
      ),
    );
  },
};

const importWorkspace = glassStationWorkspace();

export const ImportOnFirstEdit: Story = {
  args: {
    subscribeToNewNote: keyboardCommand("n"),
    workspace: { ...importWorkspace, saveDraft: fn((draft) => importWorkspace.saveDraft(draft)) },
  },
  beforeEach: () => setViewport(1280),
  play: async ({ args, canvas, userEvent }) => {
    const note = await canvas.findByRole("button", { name: "Portability Exercise" });
    await userEvent.click(note);
    const format = await canvas.findByRole("heading", { name: "Choose note format" });
    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}n{/${mod}}`);
    await expect(canvas.queryByRole("dialog", { name: "New Note" })).toBeNull();
    await userEvent.keyboard("{Alt>}n{/Alt}");
    await expect(canvas.queryByRole("dialog", { name: "New Note" })).toBeNull();
    await expect(format).toHaveFocus();

    await userEvent.click(canvas.getByRole("button", { name: "Import Obsidian Markdown" }));
    const heading = await canvas.findByRole("heading", { name: "Portability Exercise" });
    await expect(heading).toBeVisible();
    await expect(args.workspace.saveDraft).not.toHaveBeenCalled();

    const editor = canvas.getByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await userEvent.keyboard("X");
    await userEvent.click(canvas.getByRole("button", { name: "The Relay Gallery" }));
    await canvas.findByRole("heading", { name: "The Relay Gallery" });
    await expect(args.workspace.saveDraft).toHaveBeenCalledOnce();
    await expect(args.workspace.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        base: "0".repeat(64),
        steps: [expect.anything(), expect.anything()],
      }),
    );
    await userEvent.click(note);
    await expect(await canvas.findByRole("textbox", { name: "Campaign note" })).toHaveTextContent(
      "XPortability Exercise",
    );
    await expect(canvas.queryByRole("button", { name: "Import Obsidian Markdown" })).toBeNull();
  },
};

export const PfmScene: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await expect(canvas.getByRole("heading", { name: "Signal Under Glass" })).toBeVisible();
    await expect(editor.querySelector(".note-bold")).toHaveTextContent("relay crew");
    await expect(editor.querySelector(".note-italic")).toHaveTextContent("unlit");
    await expect(editor.querySelector(".note-link")).toHaveTextContent("Gallery observation glass");
    await expect(editor).toHaveTextContent("Relay hazard");
    await expect(editor).toHaveTextContent("::Unknown[_Keep delimiters_]");

    await userEvent.click(canvas.getByRole("button", { name: "Read" }));
    const preview = await canvas.findByRole("article", { name: "Note preview" });
    await expect(preview.querySelector("strong")).toHaveTextContent("relay crew");
    await expect(preview.querySelector("em")).toHaveTextContent("unlit");
    await expect(preview.querySelector("code")).toHaveTextContent("ARCHIVE");
    await expect(preview.querySelector("a, b, img")).toBeNull();
    await expect(preview).toHaveTextContent("<b>STANDBY</b>");
    await expect(preview).toHaveTextContent("An image description");
    await expect(preview).toHaveTextContent("::Unknown[_Keep delimiters_]");
    await expect(preview.querySelector("[data-note-path]")).toHaveAttribute(
      "data-note-path",
      "Rooms/The Relay Gallery.md",
    );
    await expect(await canvas.findByText("Guard · Resolve 3")).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Relay hazard" })).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Shift change" })).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Edit" }));
    await expect(editor).toHaveFocus();
    await userEvent.keyboard("X");
    await userEvent.click(canvas.getByRole("button", { name: "Read" }));
    await expect(canvas.getByRole("heading", { name: "XSignal Under Glass" })).toBeVisible();
  },
};

export const FormatReversedSelection: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const heading = await canvas.findByRole("heading", { name: "Signal at Glass Station" });
    const text = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT).nextNode();

    canvas.getByRole("textbox", { name: "Campaign note" }).focus();
    selectNodeText(text, 6, 0);
    await waitFor(() => expect(getSelection()?.toString()).toBe("Signal"));
    const modifier = primaryModifier();
    await userEvent.keyboard(`{${modifier}>}b{/${modifier}}`);
    await waitFor(() => expect(heading.querySelector("strong")?.textContent).toBe("Signal"));
    await expect(getSelection()?.toString()).toBe("Signal");
    await expect(getSelection()?.direction).toBe("backward");
  },
};

const createWorkspace = glassStationWorkspace();
let finishCreate: (() => Promise<void>) | undefined;

function endOfDraftLine(editor: HTMLElement) {
  return waitFor(() => {
    const line = Array.from(editor.querySelectorAll(".cm-line")).findLast((line) =>
      line.textContent?.includes("Ask who recorded the transmission."),
    );

    if (!line) {
      throw new Error("The end of the draft is still rendering.");
    }

    return line;
  });
}

async function expectPickerBesideCaret(picker: HTMLElement, scroller: HTMLElement) {
  await waitFor(async () => {
    const caret = getSelection()?.getRangeAt(0).getBoundingClientRect();
    const bounds = scroller.getBoundingClientRect();
    const surface = picker.closest(".general-note-picker")?.getBoundingClientRect();

    if (!caret || !surface) {
      throw new Error("Missing editor caret or picker.");
    }

    await expect(surface.left).toBeGreaterThanOrEqual(bounds.left);
    await expect(surface.right).toBeLessThanOrEqual(bounds.right);
    await expect(surface.top).toBeGreaterThanOrEqual(bounds.top);
    await expect(surface.bottom).toBeLessThanOrEqual(bounds.bottom);
    await expect(
      Math.min(Math.abs(surface.top - caret.bottom), Math.abs(surface.bottom - caret.top)),
    ).toBeLessThan(12);
  });
}

async function finishCreateDuringComposition(editor: HTMLElement) {
  const { cdp } = await import("vitest/browser");
  const text = " continues";

  await cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
  await waitFor(() => expect(editor).toHaveTextContent("@Crew Archive continues"));
  await finishCreate?.();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await expect(editor).toHaveTextContent("@Crew Archive continues");
  await cdp().send("Input.insertText", { text });
}

export const CreateGeneralNoteWithKeyboard: Story = {
  args: {
    workspace: {
      ...createWorkspace,
      createAndLink: fn((request) => {
        let release: (() => void) | undefined;

        const receipt = new Promise<void>((resolve) => {
          release = resolve;
        }).then(() => createWorkspace.createAndLink(request));

        finishCreate = async () => {
          release?.();
          await receipt;
        };

        return receipt;
      }),
    },
  },
  beforeEach: () => setViewport(700, 500),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Notes rail" }));
    await userEvent.click(canvas.getByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const scroller = editorScroller(editor);

    scroller.scrollTop = scroller.scrollHeight;
    await waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0));

    const lastLine = await endOfDraftLine(editor);

    await userEvent.click(lastLine);
    await userEvent.keyboard("{End} @Voice Archive");
    const picker = await canvas.findByRole("listbox", { name: "Create a note" });
    const option = canvas.getByRole("option", { name: "Create “Voice Archive” as General note" });
    await expect(option).toHaveAttribute("aria-selected", "true");
    await expect(editor).toHaveAttribute("aria-activedescendant", option.id);

    await expectPickerBesideCaret(picker, scroller);

    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("listbox")).toBeNull();
    await expect(editor).toHaveFocus();
    await expect(editor).toHaveTextContent("@Voice Archive");

    await userEvent.keyboard(" and @Crew Archive{ArrowDown}{Enter}");
    await waitFor(() => expect(args.workspace.createAndLink).toHaveBeenCalledOnce());
    const mod = primaryModifier();

    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(editor).toHaveTextContent("@Crew Archive");

    if (import.meta.env.MODE === "test") {
      await finishCreateDuringComposition(editor);
    } else {
      await userEvent.keyboard(" continues");
      await finishCreate?.();
    }

    await waitFor(() =>
      expect(editor).toHaveTextContent("@Voice Archive and Crew Archive continues"),
    );
    await expect(editor).toHaveFocus();
    await expect(canvas.queryByRole("listbox")).toBeNull();
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(editor).not.toHaveTextContent("Crew Archive continues");
    await expect(editor).not.toHaveTextContent("@Crew Archive");
    await expect(editor).toHaveTextContent("Crew Archive");
    editor.dispatchEvent(
      new InputEvent("beforeinput", { inputType: "historyRedo", bubbles: true, cancelable: true }),
    );
    await expect(editor).toHaveTextContent("Crew Archive continues");

    await userEvent.keyboard(" alice@example.org");
    await expect(canvas.queryByRole("listbox")).toBeNull();
    await userEvent.keyboard(" @Portability Exercise");
    await expect(
      canvas.getByText(/Portability Exercise\.md.*already exists/, {
        selector: ".general-note-picker [id] > p",
      }),
    ).toBeVisible();
    await expect(canvas.queryByRole("option")).toBeNull();
    await expect(args.workspace.createAndLink).toHaveBeenCalledOnce();
  },
};

export const FollowAndReturn: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080, 430),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const scroller = editorScroller(editor);

    const link = await canvas.findByRole("link", { name: "The Relay Gallery" });
    link.scrollIntoView({ block: "center" });
    editor.focus({ preventScroll: true });
    selectNodeText(link.firstChild, 9, 4);
    await waitFor(() => expect(getSelection()?.toString()).toBe("Relay"));
    await expect(scroller.scrollTop).toBeGreaterThan(0);
    const mod = primaryModifier();

    await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
    await expect(canvas.queryByText("Return", { exact: true })).toBeNull();

    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect(editor).toHaveFocus();
    await expect(canvas.queryByText("Follow", { exact: true })).toBeNull();
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
    // Let CodeMirror settle scroll and selection after the composition event.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const top = scroller.scrollTop;
    await expect(top).toBeGreaterThan(0);

    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect(await canvas.findByRole("heading", { name: "The Relay Gallery" })).toBeVisible();
    await expect(await canvas.findByText("Return", { exact: true })).toBeVisible();
    const destination = canvas.getByRole("textbox", { name: "Campaign note" });
    await userEvent.keyboard("{End} @Shift Log");
    await expect(await canvas.findByRole("listbox")).toBeVisible();
    await expect(canvas.queryByText("Return", { exact: true })).toBeNull();
    await userEvent.keyboard(`{${mod}>}{Shift>}{Enter}{/Shift}{/${mod}}`);
    await expect(destination).toHaveFocus();
    await expect(canvas.getByRole("listbox")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect(await canvas.findByText("Return", { exact: true })).toBeVisible();
    await userEvent.keyboard(`{${mod}>}{Shift>}{Enter}{/Shift}{/${mod}}`);

    await waitFor(() => expect(editor).toHaveFocus());
    await expect(editor).toBeVisible();
    await expect(getSelection()?.direction).toBe("backward");
    await expect(getSelection()?.toString()).toBe("Relay");
    await expect(scroller.scrollTop).toBeCloseTo(top, 0);
    await expect(canvas.queryByRole("article", { name: "Note preview" })).toBeNull();
    await expect(canvas.queryByText("Return", { exact: true })).toBeNull();
    await userEvent.keyboard("New");
    await expect(editor).toHaveTextContent("See The New Gallery.");
  },
};

function delayedLinkRead() {
  const workspace = glassStationWorkspace();
  const destination = "Rooms/The Relay Gallery.md";
  let release: (() => void) | undefined;

  return {
    workspace: {
      ...workspace,
      readNote: fn(async (handle, path) => {
        if (path === destination) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }

        return workspace.readNote(handle, path);
      }) satisfies CampaignWorkspace["readNote"],
      openDraft: workspace.openDraft.bind(workspace),
    },
    finish: () => release?.(),
  };
}

const mappingWorkspace = delayedLinkRead();

export const ReturnAfterKnownEdit: Story = {
  args: { workspace: mappingWorkspace.workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const text = (await canvas.findByRole("link", { name: "The Relay Gallery" })).firstChild;

    if (!text) {
      throw new Error("Missing link text.");
    }

    const mod = primaryModifier();

    editor.focus();
    getSelection()?.setBaseAndExtent(text, 9, text, 4);
    await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await waitFor(() => expect(args.workspace.readNote).toHaveBeenCalledOnce());

    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}X");
    await expect(editor).toHaveTextContent("TheX Relay Gallery");
    await userEvent.click(canvas.getByText(/Mara repeats the call sign/));
    await userEvent.keyboard("{End} @Return Study{Enter}");
    await expect(await canvas.findByRole("link", { name: "Return Study" })).toBeVisible();
    mappingWorkspace.finish();

    await expect(await canvas.findByText("Return", { exact: true })).toBeVisible();
    await userEvent.keyboard(`{${mod}>}{Shift>}{Enter}{/Shift}{/${mod}}`);
    await waitFor(() => expect(editor).toHaveFocus());
    await expect(getSelection()?.direction).toBe("backward");
    await expect(getSelection()?.toString()).toBe("Relay");
    await userEvent.keyboard("New");
    await expect(editor).toHaveTextContent("See TheX New Gallery.");
  },
};

const unmappableWorkspace = delayedLinkRead();

export const UnmappableReturn: Story = {
  args: { workspace: unmappableWorkspace.workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const text = (await canvas.findByRole("link", { name: "The Relay Gallery" })).firstChild;

    if (!text) {
      throw new Error("Missing link text.");
    }

    const mod = primaryModifier();

    editor.focus();
    getSelection()?.setBaseAndExtent(text, 9, text, 4);
    await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await waitFor(() => expect(args.workspace.readNote).toHaveBeenCalledOnce());

    await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}{Backspace}");
    await expect(editor).toHaveTextContent("See The Gallery.");
    unmappableWorkspace.finish();

    await expect(await canvas.findByText("Return", { exact: true })).toBeVisible();
    const target = canvas.getByRole("textbox", { name: "Campaign note" });
    await expect(target).toHaveFocus();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await userEvent.keyboard(`{${mod}>}{Shift>}{Enter}{/Shift}{/${mod}}`);
      await expect(await canvas.findByRole("alert")).toHaveTextContent(
        "Prep Vibe couldn’t restore the draft position.",
      );
      await expect(target).toHaveFocus();
      await expect(target).toBeVisible();
      await expect(await canvas.findByText("Return", { exact: true })).toBeVisible();
    }
  },
};

function pauseDestinationSave(fail = false) {
  const workspace = glassStationWorkspace();

  let release: (() => void) | undefined;

  return {
    workspace: {
      ...workspace,
      saveDraft: fn(async (draft) => {
        if (draft.path === "Rooms/The Relay Gallery.md" && !release) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });

          if (fail) {
            return Result.fail({ kind: "write-failed", message: "The workspace is unavailable." });
          }
        }

        return workspace.saveDraft(draft);
      }),
    },
    finish: () => release?.(),
  };
}

async function followGallery({
  canvas,
  userEvent,
}: Pick<Parameters<NonNullable<Story["play"]>>[0], "canvas" | "userEvent">) {
  await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
  const draft = await canvas.findByRole("textbox", { name: "Campaign note" });
  const text = (await canvas.findByRole("link", { name: "The Relay Gallery" })).firstChild;

  if (!text) {
    throw new Error("Missing link text.");
  }

  draft.focus();
  getSelection()?.setBaseAndExtent(text, 9, text, 4);
  const mod = primaryModifier();

  await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
  await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
  await expect(await canvas.findByText("Return", { exact: true })).toBeVisible();

  return {
    draft,
    destination: canvas.getByRole("textbox", { name: "Campaign note" }),
    returnShortcut: `{${mod}>}{Shift>}{Enter}{/Shift}{/${mod}}`,
  };
}

const pendingReturnSave = pauseDestinationSave();

export const TypeDuringReturn: Story = {
  args: { workspace: pendingReturnSave.workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    const { draft, destination, returnShortcut } = await followGallery({ canvas, userEvent });
    await userEvent.keyboard(`{End}!${returnShortcut}X`);
    await waitFor(() => expect(args.workspace.saveDraft).toHaveBeenCalledOnce());
    await expect(destination).toHaveTextContent("The Relay Gallery!");
    await expect(destination).not.toHaveTextContent("The Relay Gallery!X");
    pendingReturnSave.finish();

    await waitFor(() => expect(draft).toHaveFocus());
    await expect(draft).toHaveTextContent("See The X Gallery.");
  },
};

const failedReturnSave = pauseDestinationSave(true);

export const KeepTypingAfterFailedReturn: Story = {
  args: { workspace: failedReturnSave.workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    const { draft, destination, returnShortcut } = await followGallery({ canvas, userEvent });
    await userEvent.keyboard(`{End}!${returnShortcut}X`);
    await waitFor(() => expect(args.workspace.saveDraft).toHaveBeenCalledOnce());
    failedReturnSave.finish();

    await expect(await canvas.findByRole("alert")).toHaveTextContent("Couldn’t save changes.");
    await waitFor(() => expect(destination).toHaveTextContent("The Relay Gallery!X"));
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
    await expect(await canvas.findByText("Return", { exact: true })).toBeVisible();

    await userEvent.keyboard(returnShortcut);
    await waitFor(() => expect(draft).toHaveFocus());
    await expect(getSelection()?.toString()).toBe("Relay");
    await expect(draft).toHaveTextContent("See The Relay Gallery.");
  },
};

const interruptedReturnSave = pauseDestinationSave();

export const EditInterruptsReturn: Story = {
  args: { workspace: interruptedReturnSave.workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    const { draft, destination, returnShortcut } = await followGallery({ canvas, userEvent });
    await userEvent.keyboard(`{End}!${returnShortcut}X{Backspace}Y`);
    await waitFor(() => expect(args.workspace.saveDraft).toHaveBeenCalledOnce());
    await expect(destination).toHaveTextContent("The Relay Gallery!Y");
    interruptedReturnSave.finish();

    await expect(await canvas.findByText("Return", { exact: true })).toBeVisible();
    await expect(destination).toHaveFocus();
    await userEvent.keyboard(returnShortcut);
    await waitFor(() => expect(draft).toHaveFocus());
    await expect(getSelection()?.toString()).toBe("Relay");
  },
};

const protectedReturnSave = pauseDestinationSave(true);

export const KeepTypingWhenDestinationIsProtected: Story = {
  args: { workspace: protectedReturnSave.workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    const { destination, returnShortcut } = await followGallery({ canvas, userEvent });
    const mod = primaryModifier();
    await userEvent.keyboard(`{End}!{${mod}>}a{/${mod}}${returnShortcut}X`);
    await waitFor(() => expect(args.workspace.saveDraft).toHaveBeenCalledOnce());
    protectedReturnSave.finish();

    const retained = await canvas.findByRole("textbox", { name: "Copy the typing from Return" });
    await expect(retained).toHaveValue("X");
    await expect(destination).toHaveTextContent("The Relay Gallery!");
  },
};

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
    await userEvent.keyboard("Gallery arrival");

    const passage = canvas.getByText("Blue status lamps flicker in the observation glass.", {
      selector: ".cm-line",
    });

    await userEvent.click(passage);
    selectNodeText(passage.firstChild, 0, 4);
    await userEvent.keyboard("Green");

    const combat = canvas.getByText("45", { selector: ".note-field-value" });
    await userEvent.click(combat);
    selectNodeText(combat.firstChild, 0, 2);
    await userEvent.keyboard("50");

    await userEvent.click(canvas.getByRole("button", { name: "Read" }));
    const preview = await canvas.findByRole("article", { name: "Note preview" });
    await expect(canvas.getByRole("heading", { name: /^Gallery arrival$/ })).toBeVisible();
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
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const scroller = editorScroller(editor);
    scroller.scrollTop = scroller.scrollHeight;
    const deck = await canvas.findByText("Deck:", { selector: ".note-field-label" });
    const deckValue = canvas.getByText("02", { selector: ".note-field-value" });
    const heading = canvas.getByRole("heading", { name: /^Gallery access$/ });
    const addField = canvas.getByRole("button", { name: "Add field to Gallery access" });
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

    await userEvent.click(await canvas.findByRole("button", { name: "Read" }));

    const link = await canvas.findByText("Service corridor beyond the observation wing", {
      selector: "[data-note-path]",
    });

    const box = await canvas.findByRole("complementary", { name: /^Gallery access$/ });
    await expect(link).toHaveAttribute("data-note-path", "Rooms/The Relay Gallery.md");
    const linkBounds = link.getBoundingClientRect();
    const boxBounds = box.getBoundingClientRect();
    await expect(linkBounds.right).toBeLessThan(boxBounds.right);
    await expect(linkBounds.height).toBeGreaterThan(20);
    await expect(box).toHaveStyle({ borderInlineStartWidth: "0px" });

    await userEvent.click(rail);
    await userEvent.click(canvas.getByRole("button", { name: "Block source fallbacks" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Read" }));
    const preview = await canvas.findByRole("article", { name: "Note preview" });
    await expect(preview.querySelector(".note-rich-stat-sheet ul")).toHaveTextContent("Instinct:");
    await expect(preview).toHaveTextContent(":::ReadAloud[Unclosed passage]");
    await expect(preview).toHaveTextContent("The crew can still read this.");
    await expect(canvas.getByRole("heading", { name: "Relay hazard" })).toBeInTheDocument();
    await expect(canvas.getByRole("heading", { name: "Mara" })).toBeInTheDocument();
    await expect(canvas.getByRole("heading", { name: "Shift change" })).toBeInTheDocument();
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

    await userEvent.click(canvas.getByRole("button", { name: "Read" }));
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
    const scroller = editorScroller(editor);
    scroller.scrollTop = scroller.scrollHeight;

    const weapon = await canvas.findByText("Arc probe (1d10 damage)", {
      selector: ".note-field-value",
    });

    await userEvent.pointer({ keys: "[MouseLeft]", target: weapon, coords: textEdge(weapon) });
    const wordModifier = navigator.platform.includes("Mac") ? "Alt" : "Control";
    await userEvent.keyboard(`{${wordModifier}>}{Shift>}{ArrowRight}{/Shift}{/${wordModifier}}`);
    await expect(getSelection()?.toString()).toBe("Arc");
    selectNodeText(weapon.firstChild, 3, 3);
    await userEvent.keyboard(`{${wordModifier}>}{Shift>}{ArrowLeft}{/Shift}{/${wordModifier}}`);
    await expect(getSelection()?.toString()).toBe("Arc");

    const field = canvas.getByText("Weapon:", { selector: ".note-field-label" });
    selectNodeText(weapon.firstChild, 0, 0);
    await userEvent.keyboard("{ArrowLeft}");
    const { EditorView } = await import("@codemirror/view");
    const view = EditorView.findFromDOM(editor)!;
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

    const value = canvas.getByText("Arc probe (1d10 damage)", { selector: ".note-field-value" });
    await userEvent.pointer({
      keys: "[MouseLeft][MouseLeft][MouseLeft]",
      target: value,
      coords: textEdge(value),
    });
    await expect(getSelection()?.toString()).toBe("Arc probe (1d10 damage)");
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
  },
};
