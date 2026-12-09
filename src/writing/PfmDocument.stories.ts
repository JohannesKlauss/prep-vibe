import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import * as v from "valibot";
import { glassStationWorkspace } from "../../test/glass-station-workspace";
import { primaryModifier, readingShortcut, setViewport } from "../../test/writing-screen";
import {
  defaultCreateDirectories,
  notePath,
  workspaceHandle,
  type CampaignWorkspace,
} from "../workspace/campaign-workspace";
import WritingScreen from "./WritingScreen.svelte";

const workspaceId = v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e");

function workspaceFor(files: Record<string, string>) {
  const notes = Object.keys(files).map((filename) => ({
    path: v.parse(notePath, filename),
    title: filename.slice(0, -3),
    properties: { type: "general" as const },
  }));

  const campaign = {
    workspace: workspaceId,
    notes,
    createDirectories: defaultCreateDirectories,
  };

  return glassStationWorkspace(
    Result.succeed(Option.some(campaign)),
    new Map(Object.entries(files)),
  );
}

const fieldSource = [
  ":::InfoBox[Watch]",
  "",
  "- *[A][ref]:* [B][ref]",
  "",
  ":::",
  "",
  "[a\nb](Gate.md)",
  "",
  "[**A**<!-- hidden -->B](Gate.md)",
  "",
  "[ref]: Gate.md",
].join("\n");

const meta = {
  title: "Campaign/Native PFM document",
  component: WritingScreen,
  args: { workspace: workspaceFor({ "Watch.md": fieldSource, "Gate.md": "# Gate" }) },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const EditReadAndDeleteShareNativeLinks: Story = {
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    const watch = await canvas.findByRole("button", { name: "Watch" });
    await userEvent.click(watch);
    const editor = within(await canvas.findByRole("textbox", { name: "Campaign note" }));

    await expect(editor.getByText("[A][ref]:")).toBeVisible();
    await expect(editor.getByRole("link", { name: /^B$/ })).toBeVisible();
    await expect(editor.getByRole("link", { name: /^a$/ })).toBeVisible();
    const lowerLine = editor.getByRole("link", { name: /^b$/ });
    const interleaved = editor.getByRole("link", { name: "AB" });

    await expect(interleaved.querySelector("strong")).toHaveTextContent("A");

    for (const link of [lowerLine, interleaved]) {
      await userEvent.keyboard("{Meta>}");
      await userEvent.click(link);
      await userEvent.keyboard("{/Meta}");
      await expect(await canvas.findByRole("tab", { name: "Gate", selected: true })).toBeVisible();
      await userEvent.keyboard("{Meta>}w{/Meta}");
      await expect(await canvas.findByRole("tab", { name: "Watch", selected: true })).toBeVisible();
    }

    await userEvent.keyboard(readingShortcut());
    const reader = within(await canvas.findByRole("article", { name: "Note preview" }));

    await expect(reader.getByText("[A][ref]:", { selector: "dt" })).toBeVisible();
    await expect(reader.getByRole("link", { name: /^B$/ })).toBeVisible();
    await expect(reader.getAllByRole("link")).toHaveLength(3);
    await expect(reader.queryByText("hidden")).toBeNull();

    const mod = primaryModifier();

    await userEvent.keyboard(`{${mod}>}p{/${mod}}`);
    await userEvent.keyboard("ref");
    const result = await canvas.findByRole("group", { name: "content" });
    await expect(result).toHaveTextContent("[A][ref]: B");
    await userEvent.keyboard("{Escape}");

    canvas.getByRole("button", { name: "Gate" }).focus();
    await userEvent.keyboard("{Backspace}");
    const preview = await screen.findByRole("alertdialog", { name: "Delete Gate?" });

    await expect(preview).toHaveTextContent("[B][ref]");
    await expect(preview).not.toHaveTextContent("[A][ref]");
    await expect(preview.getElementsByTagName("code")).toHaveLength(4);
  },
};

const cleanupWorkspace = workspaceFor({
  "Gate.md": "# Gate",
  "A.md": "[A](Gate.md)",
  "B.md": "[B](Gate.md)",
  "C.md": "[C](Gate.md)",
});

const recoveryWarning = "The note was saved, but Prep Vibe couldn’t retire its recovery copy.";
const unconfirmedSave = "Prep Vibe couldn’t confirm the note save.";

let droppedCleanupReply = false;

const cleanupSave = fn<CampaignWorkspace["saveDraft"]>(async (draft) => {
  const saved = await cleanupWorkspace.saveDraft(draft);

  if (Result.isFailure(saved)) return saved;

  if (draft.path === "B.md" && !droppedCleanupReply) {
    droppedCleanupReply = true;

    return Result.fail({ kind: "recovery-needed", message: unconfirmedSave });
  }

  return Result.succeed({ ...saved.value, recoveryWarning });
});

export const CleanupReconcilesMountedSourceAfterReplyLoss: Story = {
  args: { workspace: { ...cleanupWorkspace, saveDraft: cleanupSave } },
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "B" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });

    await expect(within(editor).getByRole("link", { name: "B" })).toBeVisible();

    const gate = await canvas.findByRole("button", { name: "Gate" });
    gate.focus();
    await userEvent.keyboard("{Backspace}");
    const preview = within(await screen.findByRole("alertdialog", { name: "Delete Gate?" }));

    await userEvent.click(await preview.findByRole("button", { name: "Move to Trash" }));
    const stopped = await screen.findByRole("alertdialog", { name: "Backlink cleanup stopped" });

    await expect(stopped).toHaveTextContent("Prep Vibe verified the save for “B.md”.");
    const affected = within(stopped).getByRole("list", { name: "Affected notes" });
    await expect(
      within(affected)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["C.md"]);
    await expect(cleanupSave.mock.calls.map(([request]) => request.path)).toEqual(["A.md", "B.md"]);

    await userEvent.click(within(stopped).getByRole("button", { name: "Close" }));
    await expect(await canvas.findByText(`A.md. ${recoveryWarning}`)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Gate" })).toBeNull();
    await expect(within(editor).queryByRole("link", { name: "B" })).toBeNull();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    editor.focus();
    await expect(editor).toHaveFocus();
    await userEvent.keyboard("{End}X");

    await waitFor(async () => {
      const current = await cleanupWorkspace.readNote(workspaceId, v.parse(notePath, "B.md"));

      await expect(Result.isSuccess(current) && current.value.markdownLf).toBe("BX");
    });

    const mod = primaryModifier();

    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(within(editor).getByText("B", { selector: ".cm-line" })).toBeVisible();
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    const restore = within(await screen.findByRole("alertdialog", { name: "Restore Gate.md?" }));

    await userEvent.click(restore.getByRole("button", { name: "Restore" }));
    await expect(await canvas.findByRole("button", { name: "Gate" })).toBeVisible();
    await expect(within(editor).queryByRole("link", { name: "B" })).toBeNull();
  },
};

function cleanupWithUnreadableSource() {
  const workspace = workspaceFor({
    "Gate.md": "# Gate",
    "Watch.md": "[Backlink](Gate.md)",
    "Z.md": "[Later](Gate.md)",
  });

  let awaitingRead = false;

  return {
    ...workspace,
    async readNote(handle, path) {
      if (awaitingRead && path === "Watch.md") {
        awaitingRead = false;

        return Result.fail({
          kind: "note-unavailable",
          message: "Prep Vibe couldn’t read the note.",
        });
      }

      return workspace.readNote(handle, path);
    },
    saveDraft: fn<CampaignWorkspace["saveDraft"]>(async (draft) => {
      const saved = await workspace.saveDraft(draft);

      if (Result.isSuccess(saved) && draft.path === "Watch.md") {
        awaitingRead = true;

        return Result.fail({ kind: "recovery-needed", message: unconfirmedSave });
      }

      return saved;
    }),
  } satisfies CampaignWorkspace;
}

const unreadableCleanupWorkspace = cleanupWithUnreadableSource();

export const UnconfirmedCleanupRetiresStaleEditor: Story = {
  args: { workspace: unreadableCleanupWorkspace },
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    const watch = await canvas.findByRole("button", { name: "Watch" });
    await userEvent.click(watch);
    await expect(await canvas.findByRole("link", { name: "Backlink" })).toBeVisible();

    canvas.getByRole("button", { name: "Gate" }).focus();
    await userEvent.keyboard("{Backspace}");
    const preview = within(await screen.findByRole("alertdialog", { name: "Delete Gate?" }));

    await userEvent.click(await preview.findByRole("button", { name: "Move to Trash" }));
    const stopped = await screen.findByRole("alertdialog", { name: "Backlink cleanup stopped" });

    await expect(stopped).toHaveTextContent(unconfirmedSave);
    await expect(stopped).toHaveTextContent("Reopen “Watch.md” to check its saved contents.");
    await expect(
      unreadableCleanupWorkspace.saveDraft.mock.calls.map(([request]) => request.path),
    ).toEqual(["Watch.md"]);

    await userEvent.click(within(stopped).getByRole("button", { name: "Close" }));
    await expect(canvas.queryByRole("textbox", { name: "Campaign note" })).toBeNull();

    await userEvent.click(watch);
    const reopened = await canvas.findByRole("textbox", { name: "Campaign note" });

    await expect(reopened).toHaveTextContent("Backlink");
    await expect(within(reopened).queryByRole("link", { name: "Backlink" })).toBeNull();
  },
};

const readerWorkspace = workspaceFor({
  "Gate.md": "# Gate",
  "Watch.md": "[Backlink](Gate.md)",
});

const cleanupWriteError = "Prep Vibe couldn’t write Watch.md.";

export const ReaderLinksTrackDeleteAndRestoreAfterCleanupFailure: Story = {
  args: {
    workspace: {
      ...readerWorkspace,
      saveDraft: async () => Result.fail({ kind: "write-failed", message: cleanupWriteError }),
    },
  },
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Watch" }));
    await userEvent.keyboard(readingShortcut());
    const reader = within(await canvas.findByRole("article", { name: "Note preview" }));

    await expect(reader.getByRole("link", { name: "Backlink" })).toHaveAttribute(
      "aria-disabled",
      "false",
    );

    canvas.getByRole("button", { name: "Gate" }).focus();
    await userEvent.keyboard("{Backspace}");
    const preview = within(await screen.findByRole("alertdialog", { name: "Delete Gate?" }));

    await userEvent.click(preview.getByRole("button", { name: "Move to Trash" }));
    const stopped = await screen.findByRole("alertdialog", { name: "Backlink cleanup stopped" });

    await expect(stopped).toHaveTextContent(cleanupWriteError);
    await userEvent.click(within(stopped).getByRole("button", { name: "Close" }));
    await expect(reader.getByRole("link", { name: "Backlink" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    const mod = primaryModifier();

    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    const restore = within(await screen.findByRole("alertdialog", { name: "Restore Gate.md?" }));

    await userEvent.click(restore.getByRole("button", { name: "Restore" }));
    await expect(await canvas.findByRole("button", { name: "Gate" })).toBeVisible();
    const restoredLink = reader.getByRole("link", { name: "Backlink" });

    await expect(restoredLink).toHaveAttribute("aria-disabled", "false");
    await userEvent.keyboard("{Meta>}");
    await userEvent.click(restoredLink);
    await userEvent.keyboard("{/Meta}");
    await expect(await canvas.findByRole("tab", { name: "Gate", selected: true })).toBeVisible();
  },
};

export const NestedLinkKeyboardMatchesPointer: Story = {
  args: {
    workspace: workspaceFor({
      "Watch.md": "[[A](Bridge.md)](Gate.md)\n\n[[Inside](Bridge.md) outside](Gate.md)",
      "Gate.md": "# Gate",
      "Bridge.md": "# Bridge",
    }),
  },
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Watch" }));
    const editor = within(await canvas.findByRole("textbox", { name: "Campaign note" }));
    const mod = primaryModifier();

    await userEvent.click(editor.getByText("A", { selector: '[data-note-path="Bridge.md"]' }));
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect(await canvas.findByRole("tab", { name: "Bridge", selected: true })).toBeVisible();

    await userEvent.keyboard(`{${mod}>}{Shift>}{Enter}{/Shift}{/${mod}}`);
    await expect(await canvas.findByRole("tab", { name: "Watch", selected: true })).toBeVisible();
    const returned = within(await canvas.findByRole("textbox", { name: "Campaign note" }));

    await userEvent.keyboard("{Meta>}");
    await userEvent.click(returned.getByText("A", { selector: '[data-note-path="Bridge.md"]' }));
    await userEvent.keyboard("{/Meta}");
    await expect(await canvas.findByRole("tab", { name: "Bridge", selected: true })).toBeVisible();

    await userEvent.keyboard("{Meta>}w{/Meta}");
    await expect(await canvas.findByRole("tab", { name: "Watch", selected: true })).toBeVisible();
    const outside = returned.getByText("outside", { exact: true });

    const { right, top, bottom } = outside.getBoundingClientRect();

    await userEvent.pointer({
      keys: "[MouseLeft]",
      target: outside,
      coords: { clientX: right - 4, clientY: (top + bottom) / 2 },
    });
    await userEvent.keyboard(`{${mod}>}{Enter}{/${mod}}`);
    await expect(await canvas.findByRole("tab", { name: "Gate", selected: true })).toBeVisible();
  },
};
