import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import { EditorView } from "@codemirror/view";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fireEvent, fn, mocked, waitFor } from "storybook/test";
import * as v from "valibot";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import {
  editorScroller,
  keyboardCommand,
  primaryModifier,
  selectNodeText,
  setViewport,
} from "../test/writing-screen";
import {
  notePath,
  revision,
  type CampaignWorkspace,
  type NewNoteRequest,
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
    await expect(getComputedStyle(dialog, "::backdrop").backgroundColor).toBe("rgba(0, 0, 0, 0)");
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

export const CreateTypedNote: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    const opening = await canvas.findByRole("button", { name: "Signal at Glass Station" });
    opening.focus();
    await userEvent.keyboard("{Enter}");
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{End}{Shift>}{ArrowLeft}{/Shift}");
    const selection = document.getSelection();
    const previousText = selection?.toString();
    const previousAnchor = selection?.anchorOffset;
    const previousFocus = selection?.focusOffset;
    await expect(previousText).not.toBe("");

    const mod = primaryModifier();
    const newNote = `{${mod}>}n{/${mod}}`;
    const chooseRoom = "{ArrowDown}{ArrowDown}{ArrowDown}";
    await userEvent.keyboard(`${newNote}Cold Storage${chooseRoom}`);
    const room = canvas.getByRole("option", { name: "Room", selected: true });
    await expect(room).toHaveTextContent("First impression, Features, Complications");
    await userEvent.keyboard("{Escape}");
    await expect(editor).toHaveFocus();
    await expect(selection?.toString()).toBe(previousText);
    await expect(selection?.anchorOffset).toBe(previousAnchor);
    await expect(selection?.focusOffset).toBe(previousFocus);
    await expect(canvas.queryByRole("button", { name: "Cold Storage" })).toBeNull();

    await userEvent.keyboard(`${newNote}The Relay Gallery${chooseRoom}{Enter}`);
    await expect(canvas.getByRole("alert")).toHaveTextContent("Rooms/The Relay Gallery.md");
    const title = canvas.getByRole("textbox", { name: "Title" });
    await expect(title).toHaveValue("The Relay Gallery");
    await expect(canvas.getByRole("option", { name: "Room", selected: true })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await userEvent.clear(title);
    await userEvent.keyboard("Cold Storage{Enter}");
    await expect(await canvas.findByRole("heading", { name: "Cold Storage" })).toBeVisible();

    const created = canvas.getByRole("textbox", { name: "Campaign note" });
    await expect(created).toHaveFocus();

    for (const name of ["First impression", "Features", "Complications"]) {
      await expect(canvas.getByRole("heading", { name })).toBeVisible();
    }

    await userEvent.keyboard("A locked door.");
    await expect(canvas.getByText("A locked door.")).toBeVisible();
  },
};

export const CreateTypedNoteWithPointer: Story = {
  args: { workspace: glassStationWorkspace() },
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("navigation", { name: "Campaign notes" });
    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}n{/${mod}}`);
    await userEvent.keyboard("Cold Storage");
    await userEvent.click(canvas.getByRole("option", { name: "Room" }));
    await fireEvent.pointerMove(canvas.getByRole("option", { name: "Faction" }));
    await userEvent.click(canvas.getByRole("button", { name: "Create" }));
    await expect(await canvas.findByRole("heading", { name: "Features" })).toBeVisible();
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
    const surface = picker.closest(".note-type-picker")?.getBoundingClientRect();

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
    const picker = await canvas.findByRole("listbox", { name: "Note type" });
    const option = canvas.getByRole("option", { name: "General note" });
    await expect(option).toHaveAttribute("aria-selected", "true");
    await expect(editor).toHaveAttribute("aria-activedescendant", option.id);

    await expectPickerBesideCaret(picker, scroller);

    await userEvent.keyboard("{Escape}");
    await expect(canvas.queryByRole("listbox")).toBeNull();
    await expect(editor).toHaveFocus();
    await expect(editor).toHaveTextContent("@Voice Archive");

    await userEvent.keyboard(" and @Crew Archive{Enter}");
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
    await expect(canvas.getByRole("button", { name: /Link.*Portability Exercise/ })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    const existing = await canvas.findByRole("link", { name: "Portability Exercise" });
    await expect(existing).toHaveAttribute("data-note-path", "Notes/Portability Exercise.md");
    await expect(args.workspace.createAndLink).toHaveBeenCalledOnce();
  },
};

export const CreateRoomFromDraft: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(700, 500),
  play: async ({ canvas, userEvent }) => {
    const rail = await canvas.findByRole("button", { name: "Notes rail" });
    rail.focus();
    await userEvent.keyboard("{Enter}{Tab}{End}{ArrowUp}{Enter}");
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await expect(editor).toHaveFocus();
    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}{End}{/${mod}} @Leave this query{Escape}`);
    await expect(editor).toHaveTextContent("@Leave this query");
    await expect(canvas.queryByRole("listbox")).toBeNull();

    await userEvent.keyboard(" and @Cold Storage");
    const picker = await canvas.findByRole("listbox", { name: "Note type" });
    const general = canvas.getByRole("option", { name: "General note" });
    await expect(general).toHaveAttribute("aria-selected", "true");

    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    const room = canvas.getByRole("option", { name: "Room" });
    await expect(room).toHaveAttribute("aria-selected", "true");
    await expect(editor).toHaveAttribute("aria-activedescendant", room.id);
    await expect(room).toHaveAccessibleDescription("First impression, Features, Complications");
    await expectPickerBesideCaret(picker, editorScroller(editor));

    await userEvent.keyboard("{Enter} continue");
    const link = await canvas.findByRole("link", { name: "Cold Storage" });
    await expect(link).toHaveAttribute("data-note-path", "Rooms/Cold Storage.md");
    await expect(editor).toHaveTextContent("@Leave this query and Cold Storage continue");
    await expect(editor).toHaveFocus();

    await userEvent.keyboard(" @relay custodian");
    await userEvent.click(canvas.getByRole("button", { name: /Link.*Relay Custodian/ }));
    const existing = await canvas.findByRole("link", { name: "Relay Custodian" });
    await expect(existing).toHaveAttribute("data-note-path", "NPCs/Relay Custodian.md");
  },
};

export const LinkExistingNotesWithMatchingNames: Story = {
  args: {
    workspace: (() => {
      const workspace = glassStationWorkspace();

      return {
        ...workspace,
        async openLast() {
          const result = await workspace.openLast();

          if (Result.isFailure(result) || Option.isNone(result.value)) return result;

          const campaign = result.value.value;
          const template = campaign.notes[0];

          return Result.succeed(
            Option.some({
              ...campaign,
              notes: [
                ...campaign.notes,
                { ...template, title: "Archive Logs", path: v.parse(notePath, "Notes/Logs.md") },
                { ...template, title: "A/B", path: v.parse(notePath, "Notes/Archive.md") },
                { ...template, title: "A/B", path: v.parse(notePath, "NPCs/Other.md") },
              ],
            }),
          );
        },
      };
    })(),
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const mod = primaryModifier();

    await userEvent.click(await endOfDraftLine(editor));
    await userEvent.keyboard(`{${mod}>}{End}{/${mod}} @A/B{ArrowDown}{Enter}`);
    await expect(await canvas.findByRole("link", { name: "A/B" })).toHaveAttribute(
      "data-note-path",
      "NPCs/Other.md",
    );
    await userEvent.keyboard(" @Archive{Enter}");
    const links = await canvas.findAllByRole("link", { name: "A/B" });
    await expect(links[1]).toHaveAttribute("data-note-path", "Notes/Archive.md");
  },
};

export const FindNotesWhileTyping: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await userEvent.click(await endOfDraftLine(editor));
    await userEvent.keyboard("{End} @Rel");
    await expect(canvas.getByRole("button", { name: /Link to Relay Custodian/ })).toBeVisible();
    await expect(canvas.getByRole("button", { name: /Link to The Relay Gallery/ })).toBeVisible();
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}Gal");
    await expect(canvas.getByRole("button", { name: /Link to The Relay Gallery/ })).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /Link to Relay Custodian/ })).toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect(await canvas.findByRole("link", { name: "The Relay Gallery" })).toHaveAttribute(
      "data-note-path",
      "Rooms/The Relay Gallery.md",
    );
    await userEvent.keyboard(" @Relay New");
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}{Backspace}");
    await expect(canvas.getByRole("button", { name: /Create.*Relay/ })).toBeVisible();
    await userEvent.keyboard("{ArrowUp}{Enter}");
    await expect(canvas.getByRole("option", { name: "General note" })).toBeVisible();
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

const linkDeletionWorkspace = glassStationWorkspace();

export const NavigateAndBreakLink: Story = {
  args: {
    workspace: {
      ...linkDeletionWorkspace,
      async openDraft(handle, path) {
        const opened = await linkDeletionWorkspace.readNote(handle, path);

        if (Result.isFailure(opened)) return opened;

        return Result.succeed({
          kind: "ready",
          snapshot: {
            ...opened.value,
            markdownLf:
              `${testMarker}Before [Roter Weg](<../Factions/Roter%20Weg.md>) after.\n\n` +
              "See [**Bold**](<../Factions/Roter%20Weg.md>) next.\n\n" +
              "[one](a)[two](b)\n\n" +
              "[a **bc** d](a)\n\n" +
              "[a \\] b](a)\n\n" +
              "[a **\\]b**](a)",
            lineEndings: ["lf", "lf", "lf", "lf", "lf", "lf", "lf", "lf", "lf", "lf", "lf", "lf"],
          },
        });
      },
    } satisfies CampaignWorkspace,
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const link = await canvas.findByRole("link", { name: "Roter Weg" });
    const view = EditorView.findFromDOM(editor);

    if (!view) throw new Error("Missing editor view.");

    editor.focus();
    selectNodeText(link.firstChild, 9, 9);
    await userEvent.keyboard("{Delete}");
    await expect(view.state.sliceDoc()).toContain(
      "[Roter Weg](<../Factions/Roter%20Weg.md>)after.",
    );
    await userEvent.keyboard(`{${primaryModifier()}>}z{/${primaryModifier()}}`);
    selectNodeText(link.firstChild, 9, 9);
    await userEvent.keyboard("{Enter}");
    await expect(view.state.sliceDoc()).toContain(
      "[Roter Weg](<../Factions/Roter%20Weg.md>)\nafter.",
    );

    await userEvent.keyboard(`{${primaryModifier()}>}z{/${primaryModifier()}}`);
    const restored = await canvas.findByRole("link", { name: "Roter Weg" });
    selectNodeText(restored.firstChild, 9, 9);
    await userEvent.keyboard("{ArrowRight}{ArrowLeft}{ArrowLeft}");
    await expect(view.state.selection.main.head).toBe(
      view.state.sliceDoc().indexOf("Roter Weg") + 8,
    );
    await userEvent.keyboard("{Enter}");
    await expect(view.state.sliceDoc()).toContain("[Roter We\ng](<../Factions/Roter%20Weg.md>)");

    await canvas.findByRole("link", { name: "Bold" });
    view.dispatch({ selection: { anchor: view.state.sliceDoc().indexOf("Bold") + 4 } });
    await userEvent.keyboard("{ArrowRight}{ArrowLeft}{ArrowLeft}");
    await expect(view.state.selection.main.head).toBe(view.state.sliceDoc().indexOf("Bold") + 3);
    view.dispatch({ selection: { anchor: view.state.sliceDoc().indexOf("Bold") + 4 } });
    await userEvent.keyboard("{Delete}");
    await expect(view.state.sliceDoc()).toContain("[**Bold**](<../Factions/Roter%20Weg.md>)next.");

    view.dispatch({ selection: { anchor: view.state.sliceDoc().indexOf("one") + 3 } });
    await userEvent.keyboard("{Delete}");
    await expect(view.state.sliceDoc()).toContain("[one](a)[wo](b)");

    view.dispatch({ selection: { anchor: view.state.sliceDoc().indexOf("a **bc") + 2 } });
    await userEvent.keyboard("{Delete}");
    await expect(view.state.sliceDoc()).toContain("[a **c** d](a)");

    view.dispatch({ selection: { anchor: view.state.sliceDoc().indexOf("a \\]") + 2 } });
    await userEvent.keyboard("{Delete}");
    await expect(view.state.sliceDoc()).toContain("[a  b](a)");

    view.dispatch({ selection: { anchor: view.state.sliceDoc().indexOf("a **\\]b") + 2 } });
    await userEvent.keyboard("{Delete}");
    await expect(view.state.sliceDoc()).toContain("[a **b**](a)");
  },
};

export const EraseLinkText: Story = {
  args: {
    workspace: {
      ...linkDeletionWorkspace,
      async openDraft(handle, path) {
        const opened = await linkDeletionWorkspace.readNote(handle, path);

        if (Result.isFailure(opened)) {
          return opened;
        }

        return Result.succeed({
          kind: "ready",
          snapshot: {
            ...opened.value,
            markdownLf:
              `${testMarker}Before [test](<../Rooms/The Relay Gallery.md>) after.\n\n` +
              "See [**A**](<../Rooms/The Relay Gallery.md>) next.\n\n" +
              "Read [\\]](<../Rooms/The Relay Gallery.md>) last.",
            lineEndings: ["lf", "lf", "lf", "lf", "lf", "lf"],
          },
        });
      },
      async saveDraft() {
        return Result.succeed({ revision: v.parse(revision, "b".repeat(64)) });
      },
    } satisfies CampaignWorkspace,
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const link = await canvas.findByRole("link", { name: "test" });

    editor.focus();
    selectNodeText(link.firstChild, 4, 4);
    await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Backspace}{Backspace}{Backspace}");
    await expect(canvas.getByRole("link", { name: "t" })).toBeVisible();

    await userEvent.keyboard("{Backspace}");
    await expect(editor).toHaveTextContent("Before after.");

    const formattedLink = await canvas.findByRole("link", { name: "A" });
    const formattedLabel = formattedLink.querySelector("strong");
    selectNodeText(formattedLabel?.firstChild ?? null, 1, 1);
    await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Backspace}");
    await expect(editor).toHaveTextContent("See next.");

    const escapedLink = await canvas.findByRole("link", { name: "]" });
    selectNodeText(escapedLink.firstChild, 1, 1);
    await expect(await canvas.findByText("Follow", { exact: true })).toBeVisible();
    await userEvent.keyboard("{Backspace}");
    await expect(editor).toHaveTextContent("Read last.");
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
