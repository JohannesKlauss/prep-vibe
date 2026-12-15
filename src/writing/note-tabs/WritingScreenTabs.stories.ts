import { defaultCreateDirectories } from "../../workspace/campaign-workspace";
import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fireEvent, fn, waitFor } from "storybook/test";
import * as v from "valibot";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import {
  commandClick,
  editorScroller,
  keyboardCommand,
  primaryModifier,
  readingShortcut,
  selectNodeText,
  setViewport,
} from "../../../test/writing-screen";
import {
  notePath,
  revision,
  workspaceHandle,
  type CampaignWorkspace,
  type NotePath,
} from "../../workspace/campaign-workspace";
import { pfmMarker } from "../../authoring/pfm/note-protection";
import WritingScreen from "../WritingScreen.svelte";

const meta = {
  title: "Campaign/Note Tabs",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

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
    await userEvent.keyboard(readingShortcut());
    const preview = await canvas.findByRole("article", { name: "Note preview" });
    const readGallery = await canvas.findByRole("link", { name: "The Relay Gallery" });
    await commandClick(readGallery);
    const activeTab = await canvas.findByRole("tab", { name: "The Relay Gallery", selected: true });
    await expect(canvas.getAllByRole("tab")).toHaveLength(2);
    const originTab = canvas.getByRole("tab", { name: "Signal Under Glass", selected: false });
    activeTab.focus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect(originTab).toHaveFocus();
    await expect(activeTab).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("[Space>]");
    await expect(originTab).toHaveFocus();
    await expect(activeTab).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("[/Space]");
    await expect(originTab).toHaveAttribute("aria-selected", "true");

    originTab.focus();
    await userEvent.keyboard("[Space>]");
    await expect(originTab).toHaveFocus();
    await userEvent.keyboard("[/Space]");

    await userEvent.click(activeTab);
    activeTab.focus();
    await userEvent.keyboard("{ArrowLeft}");
    await userEvent.keyboard("{Enter}");
    await expect(originTab).toHaveAttribute("aria-selected", "true");
    await expect(preview).toBeVisible();
  },
};

export const CompactRailBlocksBackgroundTabs: Story = {
  args: {
    workspace: glassStationWorkspace(),
    initialTabLayout: {
      active: { kind: "note", path: v.parse(notePath, "Sessions/Signal Under Glass.md") },
      tabs: [
        { kind: "note", path: v.parse(notePath, "Rooms/The Relay Gallery.md") },
        { kind: "note", path: v.parse(notePath, "Sessions/Signal Under Glass.md") },
      ],
    },
  },
  beforeEach: () => setViewport(700),
  play: async ({ canvas, userEvent }) => {
    const inactive = await canvas.findByRole("tab", { name: "The Relay Gallery", selected: false });
    const toggle = canvas.getByRole("button", { name: "Notes rail" });
    await userEvent.click(toggle);
    const rail = await canvas.findByRole("dialog", { name: "Notes rail" });
    const { left, top, width, height } = inactive.getBoundingClientRect();
    const clientX = left + width / 2;
    const clientY = top + height / 2;
    const target = document.elementFromPoint(clientX, clientY);

    if (!target) throw new Error("Missing toolbar click target");

    await userEvent.pointer({ keys: "[MouseLeft]", target, coords: { clientX, clientY } });
    await expect(inactive).toHaveAttribute("aria-selected", "false");
    await expect(rail).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Close notes rail" }));
    await expect(toggle).toHaveFocus();
  },
};

const tabCampaign = {
  pdfs: [],
  createDirectories: defaultCreateDirectories,
  workspace: v.parse(workspaceHandle, "703eec14-9415-4037-bb19-e656d326d98e"),
  notes: Array.from({ length: 9 }, (_, index) => ({
    path: v.parse(notePath, `Tab ${index + 1}.md`),
    title: `Tab ${index + 1}`,
    properties: { type: "general" as const },
  })),
};

const sourceAnchor = "6a92bca9-6395-46e7-9e1d-33212c6ebc23";

function tabSnapshot(path: NotePath, sourceLinks: boolean) {
  const index = tabCampaign.notes.findIndex((note) => note.path === path);
  const note = tabCampaign.notes[index];
  const next = index === 8 ? tabCampaign.notes[7] : tabCampaign.notes[index + 1];

  if (!note) {
    return Result.fail({ kind: "note-unavailable", message: "That note is unavailable." } as const);
  }

  const fragment = sourceLinks && index === 7 ? `#${sourceAnchor}` : "";
  const marker = sourceLinks && index === 8 ? `<!-- prep-vibe:block ${sourceAnchor} -->\n` : "";

  const markdownLf = `${pfmMarker}\n\n# ${note.title}\n\n${marker}[Open ${next.title}](${encodeURIComponent(next.path)}${fragment})`;

  return Result.succeed({
    path,
    markdownLf,
    lineEndings: Array.from(markdownLf.matchAll(/\n/g), () => "lf" as const),
    revision: v.parse(revision, "0".repeat(64)),
  });
}

function evictionWorkspace(sourceLinks = false) {
  let failing = true;
  let canRecover = false;

  const workspace: CampaignWorkspace = {
    ...glassStationWorkspace(Result.succeed(Option.some(tabCampaign))),
    async saveDraft(draft) {
      return failing && draft.path === tabCampaign.notes[0].path
        ? Result.fail({ kind: "write-failed", message: "Disk unavailable." })
        : Result.succeed({ revision: v.parse(revision, "1".repeat(64)) });
    },
    async recoverDraft() {
      return canRecover
        ? Result.succeed(undefined)
        : Result.fail({ kind: "write-failed", message: "Recovery unavailable." });
    },
    async readNote(_handle, path) {
      return tabSnapshot(path, sourceLinks);
    },
    async openDraft(_handle, path) {
      const read = tabSnapshot(path, sourceLinks);

      return Result.isSuccess(read)
        ? Result.succeed({ kind: "ready", snapshot: read.value })
        : read;
    },
  };

  return {
    workspace,
    blockSave: () => (failing = true),
    allowSave: () => (failing = false),
    blockRecovery: () => (canRecover = false),
    allowRecovery: () => (canRecover = true),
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
    await userEvent.keyboard(readingShortcut());

    for (let index = 2; index <= 8; index += 1) {
      await commandClick(await canvas.findByRole("link", { name: `Open Tab ${index}` }));
      await expect(
        await canvas.findByRole("tab", { name: `Tab ${index}`, selected: true }),
      ).toBeVisible();
    }

    await userEvent.keyboard("{Meta>}1{/Meta}");
    await userEvent.keyboard(readingShortcut());
    await userEvent.keyboard("Draft ");
    await userEvent.keyboard("{Meta>}8{/Meta}");
    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}o{/${mod}}`);
    await userEvent.keyboard("Tab 9");
    await canvas.findByRole("option", { name: "Tab 9 General", selected: true });
    await userEvent.keyboard("{Enter}");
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

const sourceEviction = evictionWorkspace(true);

export const DismissSupersededSourceRetry: Story = {
  args: { workspace: sourceEviction.workspace },
  beforeEach: async () => {
    sourceEviction.blockSave();
    sourceEviction.blockRecovery();
    await setViewport(1080);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Tab 1" }));

    for (let index = 2; index <= 8; index += 1) {
      await commandClick(await canvas.findByRole("link", { name: `Open Tab ${index}` }));
      await canvas.findByRole("tab", { name: `Tab ${index}`, selected: true });
    }

    await userEvent.keyboard("{Meta>}1{/Meta}");
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await waitFor(() => expect(editor).toHaveFocus());
    await userEvent.keyboard("Draft ");
    await userEvent.keyboard("{Meta>}8{/Meta}");
    await commandClick(await canvas.findByRole("link", { name: "Open Tab 9" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Couldn’t save or recover “Tab 1”. Its tab is still open.",
    );
    await expect(canvas.getByRole("button", { name: "Retry" })).toBeEnabled();

    const mod = primaryModifier();
    await userEvent.keyboard(`{${mod}>}n{/${mod}}`);
    await canvas.findByRole("dialog", { name: "New Note" });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(canvas.queryByRole("dialog", { name: "New Note" })).toBeNull());

    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Couldn’t save or recover “Tab 1”. Its tab is still open.",
    );
    await expect(canvas.queryByRole("button", { name: "Retry" })).toBeNull();
    await expect(canvas.getByRole("tab", { name: "Tab 8", selected: true })).toBeVisible();
    await waitFor(() =>
      expect(canvas.getByRole("textbox", { name: "Campaign note" })).toHaveFocus(),
    );
    await expect(canvas.queryByRole("tab", { name: "Tab 9" })).toBeNull();

    await commandClick(await canvas.findByRole("link", { name: "Open Tab 9" }));
    const retry = await canvas.findByRole("button", { name: "Retry" });
    sourceEviction.allowRecovery();
    await userEvent.click(retry);

    await expect(await canvas.findByRole("tab", { name: "Tab 9", selected: true })).toBeVisible();
    await expect(canvas.queryByRole("tab", { name: "Tab 1" })).toBeNull();
    await expect(canvas.queryByRole("alert")).toBeNull();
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

    const dialog = await canvas.findByRole("alertdialog", {
      name: "Couldn’t recover unsaved changes",
    });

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
    await expect(await canvas.findByRole("button", { name: "Rename Tab 9" })).toBeVisible();
  },
};

export const CloseUnmarkedTab: Story = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    await canvas.findByRole("tab", { name: "Signal Under Glass" });
    await userEvent.click(canvas.getByRole("button", { name: "Dispatch Notes" }));
    await expect(
      await canvas.findByRole("button", { name: "Rename Dispatch Notes" }),
    ).toBeVisible();
    await userEvent.keyboard("{Meta>}w{/Meta}");

    await expect(await canvas.findByText("Choose a note to edit.")).toBeVisible();
    await expect(canvas.queryByRole("tablist", { name: "Open documents" })).toBeNull();
  },
};
