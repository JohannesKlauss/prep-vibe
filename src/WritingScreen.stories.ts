import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fireEvent, fn, mocked, waitFor } from "storybook/test";
import * as v from "valibot";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import {
  notePath,
  revision,
  workspaceHandle,
  type CampaignWorkspace,
  type NewNoteRequest,
  type NotePath,
} from "./campaign-workspace";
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

async function commandClick(link: HTMLElement) {
  await fireEvent.pointerDown(link, { metaKey: true });
  await fireEvent.mouseDown(link, { metaKey: true });
  await fireEvent.click(link, { metaKey: true });
}

export const OpenLinkedTabs: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080, 430),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const origin = await canvas.findByRole("textbox", { name: "Campaign note" });
    origin.focus();
    await userEvent.keyboard("Draft ");
    const scroller = editorScroller(origin);
    const gallery = await canvas.findByRole("link", { name: "The Relay Gallery" });
    gallery.scrollIntoView({ block: "center" });
    selectNodeText(gallery.firstChild, 9, 4);
    await waitFor(() => expect(getSelection()?.direction).toBe("backward"));
    await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const top = scroller.scrollTop;
    await expect(top).toBeGreaterThan(0);

    await commandClick(gallery);
    await expect(
      await canvas.findByRole("tab", { name: "The Relay Gallery", selected: true }),
    ).toBeVisible();
    await userEvent.keyboard("{Meta>}1{/Meta}");
    await waitFor(() => expect(origin).toHaveFocus());
    await expect(getSelection()?.direction).toBe("backward");
    await expect(getSelection()?.toString()).toBe("Relay");
    await expect(scroller.scrollTop).toBeCloseTo(top, 0);

    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(origin).not.toHaveTextContent("Draft Signal Under Glass");
    await userEvent.click(canvas.getByRole("button", { name: "Read" }));
    const preview = await canvas.findByRole("article", { name: "Note preview" });
    const readGallery = await canvas.findByRole("link", { name: "The Relay Gallery" });
    await commandClick(readGallery);
    await expect(
      await canvas.findByRole("tab", { name: "The Relay Gallery", selected: true }),
    ).toBeVisible();
    await expect(canvas.getAllByRole("tab")).toHaveLength(2);
    await userEvent.keyboard("{Meta>}1{/Meta}");
    await expect(preview).toBeVisible();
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

const tabCampaign = {
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
  notes: Array.from({ length: 9 }, (_, index) => ({
    path: v.parse(notePath, `Tab ${index + 1}.md`),
    title: `Tab ${index + 1}`,
  })),
};

function tabSnapshot(path: NotePath) {
  const index = tabCampaign.notes.findIndex((note) => note.path === path);
  const note = tabCampaign.notes[index];
  const next = index === 8 ? tabCampaign.notes[7] : tabCampaign.notes[index + 1];

  if (!note) {
    return Result.fail({ kind: "note-unavailable", message: noteUnavailable } as const);
  }

  const markdownLf = `${testMarker}# ${note.title}\n\n[Open ${next.title}](${encodeURIComponent(next.path)})`;

  return Result.succeed({
    path,
    markdownLf,
    lineEndings: Array.from(markdownLf.matchAll(/\n/g), () => "lf" as const),
    revision: v.parse(revision, "0".repeat(64)),
  });
}

function evictionWorkspace() {
  let failing = true;

  const workspace: CampaignWorkspace = {
    ...glassStationWorkspace(Result.succeed(Option.some(tabCampaign))),
    async saveDraft(draft) {
      return failing && draft.path === tabCampaign.notes[0].path
        ? Result.fail({ kind: "write-failed", message: "Disk unavailable." })
        : Result.succeed({ revision: v.parse(revision, "1".repeat(64)) });
    },
    async recoverDraft() {
      return Result.fail({ kind: "write-failed", message: "Recovery unavailable." });
    },
    async readNote(_handle, path) {
      return tabSnapshot(path);
    },
    async openDraft(_handle, path) {
      const read = tabSnapshot(path);

      return Result.isSuccess(read)
        ? Result.succeed({ kind: "ready", snapshot: read.value })
        : read;
    },
  };

  return {
    workspace,
    blockSave: () => (failing = true),
    allowSave: () => (failing = false),
  };
}

const eviction = evictionWorkspace();

export const RetainTabWhenEvictionFails: Story = {
  args: { workspace: eviction.workspace },
  beforeEach: async () => {
    eviction.blockSave();
    await setViewport(1080);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Tab 1" }));
    await userEvent.click(await canvas.findByRole("button", { name: "Read" }));

    for (let index = 2; index <= 8; index += 1) {
      await commandClick(await canvas.findByRole("link", { name: `Open Tab ${index}` }));
      await expect(
        await canvas.findByRole("tab", { name: `Tab ${index}`, selected: true }),
      ).toBeVisible();
    }

    await userEvent.keyboard("{Meta>}1{/Meta}");
    await userEvent.click(await canvas.findByRole("button", { name: "Edit" }));
    await userEvent.keyboard("Draft ");
    await userEvent.keyboard("{Meta>}8{/Meta}");
    await commandClick(await canvas.findByRole("link", { name: "Open Tab 9" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Couldn’t save or recover “Tab 1”. Its tab is still open.",
    );
    await expect(canvas.getByRole("tab", { name: "Tab 8", selected: true })).toBeVisible();
    await expect(canvas.getAllByRole("tab")).toHaveLength(8);
    await expect(canvas.queryByRole("tab", { name: "Tab 9" })).toBeNull();

    eviction.allowSave();
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    await expect(await canvas.findByRole("tab", { name: "Tab 9", selected: true })).toHaveAttribute(
      "aria-keyshortcuts",
      "Meta+8",
    );
    await expect(canvas.queryByRole("tab", { name: "Tab 1" })).toBeNull();
    await userEvent.keyboard("{Meta>}w{/Meta}");
    await expect(await canvas.findByRole("tab", { name: "Tab 8", selected: true })).toBeVisible();
    await expect(canvas.getAllByRole("tab")).toHaveLength(7);
  },
};

export const ReopenParkedGoOriginAtCapacity: Story = {
  args: { workspace: evictionWorkspace().workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Tab 1" }));

    for (let index = 2; index <= 8; index += 1) {
      await commandClick(await canvas.findByRole("link", { name: `Open Tab ${index}` }));
      await expect(
        await canvas.findByRole("tab", { name: `Tab ${index}`, selected: true }),
      ).toBeVisible();
    }

    await userEvent.keyboard("{Meta>}1{/Meta}");
    await userEvent.keyboard("Draft ");
    await userEvent.keyboard("{Meta>}8{/Meta}");
    const link = await canvas.findByRole("link", { name: "Open Tab 9" });
    selectNodeText(link.firstChild, 2, 2);
    await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect(await canvas.findByRole("tab", { name: "Tab 9", selected: true })).toBeVisible();

    await commandClick(await canvas.findByRole("link", { name: "Open Tab 8" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Couldn’t save or recover “Tab 1”. Its tab is still open.",
    );
    await expect(canvas.getByRole("tab", { name: "Tab 9", selected: true })).toBeVisible();
    await expect(canvas.getByRole("tab", { name: "Tab 1" })).toBeVisible();
  },
};

const pausingLinkedOpen = glassStationWorkspace();
let finishLinkedOpen: (() => void) | undefined;

export const FinishCompositionBeforeOpeningATab: Story = {
  args: {
    workspace: {
      ...pausingLinkedOpen,
      openDraft: fn<CampaignWorkspace["openDraft"]>(async (handle, path) => {
        if (path === "Rooms/The Relay Gallery.md") {
          await new Promise<void>((resolve) => (finishLinkedOpen = resolve));
        }

        return pausingLinkedOpen.openDraft(handle, path);
      }),
    },
  },
  beforeEach: async () => {
    finishLinkedOpen = undefined;
    await setViewport(1080);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await commandClick(await canvas.findByRole("link", { name: "The Relay Gallery" }));
    await waitFor(() => expect(finishLinkedOpen).toBeDefined());
    await fireEvent.compositionStart(editor);
    finishLinkedOpen?.();
    await expect(
      await canvas.findByText("Finish composing text before leaving this note."),
    ).toBeVisible();
    await expect(
      canvas.getByRole("tab", { name: "Signal Under Glass", selected: true }),
    ).toBeVisible();
    await expect(editor).toHaveFocus();
    await fireEvent.compositionEnd(editor);
  },
};

export const ConfirmDiscardForEachBlockedTab: Story = {
  args: {
    subscribeToClose: keyboardCommand("q"),
    requestExit: fn(),
    workspace: {
      ...glassStationWorkspace(),
      async saveDraft() {
        return Result.fail({ kind: "write-failed", message: "Disk unavailable." });
      },
      async recoverDraft() {
        return Result.fail({ kind: "write-failed", message: "Recovery unavailable." });
      },
    },
  },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const origin = await canvas.findByRole("textbox", { name: "Campaign note" });
    origin.focus();
    await userEvent.keyboard("Draft ");
    await commandClick(await canvas.findByRole("link", { name: "The Relay Gallery" }));
    const destination = await canvas.findByRole("textbox", { name: "Campaign note" });
    await waitFor(() => expect(destination).toHaveFocus());
    await userEvent.keyboard("Gallery ");
    await userEvent.keyboard("{Alt>}q{/Alt}");

    const dialog = await canvas.findByRole("dialog", { name: "Couldn’t recover unsaved changes" });
    await expect(dialog).toHaveTextContent("Sessions/Signal Under Glass.md");
    const discard = canvas.getByRole("button", { name: "Discard Changes and Close" });
    await userEvent.click(discard);
    await waitFor(() => expect(dialog).toHaveTextContent("Rooms/The Relay Gallery.md"));
    await expect(args.requestExit).not.toHaveBeenCalled();
    await userEvent.click(discard);
    await waitFor(() =>
      expect(args.requestExit).toHaveBeenCalledWith([
        expect.objectContaining({ path: "Sessions/Signal Under Glass.md" }),
        expect.objectContaining({ path: "Rooms/The Relay Gallery.md" }),
      ]),
    );
  },
};

export const FollowBackToParkedEditor: Story = {
  args: { workspace: evictionWorkspace().workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Tab 8" }));
    const original = await canvas.findByRole("textbox", { name: "Campaign note" });
    original.focus();
    await userEvent.keyboard("Draft ");
    const mod = primaryModifier();

    for (const index of [9, 8]) {
      const link = await canvas.findByRole("link", { name: `Open Tab ${index}` });
      selectNodeText(link.firstChild, 2, 2);
      await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
      await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
      await expect(
        await canvas.findByRole("tab", { name: `Tab ${index}`, selected: true }),
      ).toBeVisible();
    }

    await expect(original).toBeVisible();
    await expect(original).toHaveFocus();
    await expect(original).toHaveTextContent("Draft Tab 8");
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(original).not.toHaveTextContent("Draft Tab 8");
    await userEvent.keyboard(`{${mod}>}{Shift>}{Enter}{/Shift}{/${mod}}`);
    await expect(await canvas.findByRole("tab", { name: "Tab 9", selected: true })).toBeVisible();
    await expect(await canvas.findByRole("heading", { name: "Tab 9" })).toBeVisible();
  },
};

export const CloseTabWhileChoosingFormat: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    await canvas.findByRole("tab", { name: "Signal Under Glass" });
    await userEvent.click(canvas.getByRole("button", { name: "Portability Exercise" }));
    await expect(await canvas.findByRole("heading", { name: "Choose note format" })).toBeVisible();
    await userEvent.keyboard("{Meta>}w{/Meta}");

    await expect(await canvas.findByText("Choose a note to edit.")).toBeVisible();
    await expect(canvas.queryByRole("tablist", { name: "Open notes" })).toBeNull();
  },
};
