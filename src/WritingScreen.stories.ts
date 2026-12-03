import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fn, waitFor } from "storybook/test";
import * as v from "valibot";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import { revision, type CampaignWorkspace } from "./campaign-workspace";
import WritingScreen from "./WritingScreen.svelte";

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
    await expect(rail).toBeVisible();
    await expect(rail.getElementsByTagName("button")[0]).toHaveFocus();
    await userEvent.keyboard("{End}{Enter}");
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

const readableWorkspace = glassStationWorkspace();
const noteUnavailable = "That note is unavailable.";

export const ReadErrorWhileScrolled: Story = {
  args: {
    workspace: {
      ...readableWorkspace,
      async readNote(workspace, path) {
        return path === "Rooms/The Relay Gallery.md"
          ? Result.fail({ kind: "note-unavailable", message: noteUnavailable })
          : readableWorkspace.readNote(workspace, path);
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

export const UnsavedDraftAfterDiskChange: Story = {
  args: {
    subscribeToClose: keyboardCommand("q"),
    requestExit: fn(async () => {}),
    workspace: {
      ...glassStationWorkspace(),
      async saveDraft() {
        return Result.fail({
          kind: "revision-mismatch",
          message: "This note changed on disk. Your edits are still open.",
        });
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
    await expect(await canvas.findByRole("alert")).toHaveTextContent("This note changed on disk");
    await expect(editor).toHaveTextContent("Draft Signal at Glass Station");

    editor.focus();
    await userEvent.keyboard("{Alt>}q{/Alt}");
    await expect(args.requestExit).not.toHaveBeenCalled();
    await expect(editor).toHaveTextContent("Draft Signal at Glass Station");
  },
};

const compositionWorkspace = glassStationWorkspace();

export const ComposedUnicode: Story = {
  args: {
    workspace: {
      ...compositionWorkspace,
      async readNote(handle, path) {
        const opened = await compositionWorkspace.readNote(handle, path);

        return Result.isSuccess(opened)
          ? Result.succeed({ ...opened.value, markdownLf: "# A😀B", lineEndings: [] })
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
    await userEvent.click(editor);

    await cdp().send("Input.imeSetComposition", {
      text: "hana",
      selectionStart: 4,
      selectionEnd: 4,
      replacementStart: 3,
      replacementEnd: 5,
    });
    await waitFor(() => expect(editor).toHaveTextContent("AhanaB"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(args.workspace.saveDraft).not.toHaveBeenCalled();

    await cdp().send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
    await waitFor(() => expect(editor).toHaveTextContent("A😀B"));
    await expect(args.workspace.saveDraft).not.toHaveBeenCalled();

    await cdp().send("Input.imeSetComposition", {
      text: "😁",
      selectionStart: 2,
      selectionEnd: 2,
      replacementStart: 3,
      replacementEnd: 5,
    });
    await cdp().send("Input.insertText", { text: "😁" });
    await waitFor(() => expect(args.workspace.saveDraft).toHaveBeenCalledOnce());
    await expect(editor).toHaveTextContent("A😁B");
    await expect(args.workspace.saveDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        steps: [{ changes: [{ fromUtf16: 3, toUtf16: 5, insertLf: "😁", lineEndings: [] }] }],
      }),
    );
  },
};

const endingWorkspace = glassStationWorkspace();

export const GeneratedLineEndings: Story = {
  args: {
    workspace: {
      ...endingWorkspace,
      async readNote(handle, path) {
        const opened = await endingWorkspace.readNote(handle, path);

        if (Result.isFailure(opened)) {
          return opened;
        }

        return Result.succeed(
          path.startsWith("Sessions/")
            ? {
                ...opened.value,
                markdownLf: "Prior\nBeforeAfter!\nNext",
                lineEndings: ["cr", "lf"],
              }
            : { ...opened.value, markdownLf: "Unbroken", lineEndings: [] },
        );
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
            { changes: [{ fromUtf16: 12, toUtf16: 12, insertLf: "\n", lineEndings: ["cr"] }] },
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
            { changes: [{ fromUtf16: 18, toUtf16: 18, insertLf: "\n", lineEndings: ["lf"] }] },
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
          steps: [{ changes: [{ fromUtf16: 2, toUtf16: 2, insertLf: "\n", lineEndings: ["lf"] }] }],
        }),
      ),
    );
  },
};
