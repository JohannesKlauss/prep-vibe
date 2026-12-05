import { Result } from "@praha/byethrow";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { Option } from "byenull";
import { expect, fireEvent, fn, waitFor } from "storybook/test";
import * as v from "valibot";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import { notePath, type CampaignWorkspace, type DraftChanges } from "./campaign-workspace";
import { updateOfferId, type AppUpdate } from "./tauri-update";
import WritingScreen from "./WritingScreen.svelte";

const offer = {
  id: v.parse(updateOfferId, "57438d83-20fd-4229-9b04-52c56c00e8d0"),
  version: "0.1.2",
};

const iconName = `Update Prep Vibe to ${offer.version}`;

const meta = {
  title: "Campaign/App Update",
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

function waitUntilReleased() {
  let release = () => {};

  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { pending, release: () => release() };
}

function subscribeToShortcut(key: string) {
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

const available = () => Promise.resolve(Result.succeed({ kind: "available", offer } as const));
const succeed = () => Promise.resolve(Result.succeed(undefined));
const download = waitUntilReleased();
const save = waitUntilReleased();
const updateWorkspace = glassStationWorkspace();
let failSave = true;

const saveDraft = fn<CampaignWorkspace["saveDraft"]>(async (draft) => {
  await save.pending;

  if (failSave) {
    failSave = false;

    return Result.fail({ kind: "write-failed", message: "Couldn’t save changes." });
  }

  return updateWorkspace.saveDraft(draft);
});

const appUpdate = {
  check: fn(available),
  download: fn<AppUpdate["download"]>(async () => {
    await download.pending;

    return Result.succeed(undefined);
  }),
  install: fn(succeed),
} satisfies AppUpdate;

export const SaveBeforeRestart: Story = {
  args: {
    appUpdate,
    workspace: { ...updateWorkspace, saveDraft },
    requestExit: fn(() => Promise.resolve()),
    subscribeToClose: subscribeToShortcut("q"),
  },
  beforeEach: () => {
    failSave = true;

    return setViewport(1080);
  },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const icon = await canvas.findByRole("button", { name: iconName });
    await expect(icon).toHaveAttribute("title", iconName);
    icon.focus();
    await userEvent.keyboard("{Enter}");
    await expect(await canvas.findByText("Downloading update…")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Later" }));
    await userEvent.click(editor);
    await userEvent.keyboard("{Home}Fresh draft. ");
    await expect(editor).toHaveTextContent("Fresh draft.");
    download.release();
    await userEvent.click(icon);
    const install = await canvas.findByRole("button", { name: "Install and Restart" });
    await expect(appUpdate.download).toHaveBeenCalledOnce();
    await userEvent.click(install);
    await waitFor(() => expect(saveDraft).toHaveBeenCalledOnce());
    await userEvent.keyboard("{Alt>}q{/Alt}");
    await expect(args.requestExit).not.toHaveBeenCalled();
    await expect(appUpdate.install).not.toHaveBeenCalled();
    save.release();
    await userEvent.click(await canvas.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(canvas.queryByRole("alert")).toBeNull());
    await expect(editor).toHaveTextContent("Fresh draft.");
    await userEvent.click(icon);
    await userEvent.click(await canvas.findByRole("button", { name: "Install and Restart" }));
    await waitFor(() => expect(appUpdate.install).toHaveBeenCalledOnce());
  },
};

const workspaceWithLongRail = glassStationWorkspace();

const placeholderNotes = Array.from({ length: 60 }, (_, index) => ({
  path: v.parse(notePath, `Notes/Update test note ${index}.md`),
  title: `Update test note ${index}`,
}));

export const UpdateAtBottomOfCompactRail: Story = {
  args: {
    appUpdate: { check: available, download: succeed, install: succeed },
    workspace: {
      ...workspaceWithLongRail,
      async openLast() {
        const result = await workspaceWithLongRail.openLast();

        if (Result.isSuccess(result) && Option.isSome(result.value)) {
          return Result.succeed(Option.some({ ...result.value.value, notes: placeholderNotes }));
        }

        return result;
      },
    },
    subscribeToCheckUpdate: subscribeToShortcut("u"),
  },
  beforeEach: () => setViewport(700, 500),
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("button", { name: "Notes rail" });
    await expect(canvas.queryByRole("button", { name: iconName })).toBeNull();
    await userEvent.keyboard("{Alt>}u{/Alt}");
    const navigation = await canvas.findByRole("navigation", { name: "Campaign notes" });
    const icon = await canvas.findByRole("button", { name: iconName });
    const before = icon.getBoundingClientRect();
    navigation.scrollTop = navigation.scrollHeight;
    await waitFor(() => expect(navigation.scrollTop).toBeGreaterThan(0));
    const after = icon.getBoundingClientRect();
    await expect(after.bottom).toBe(before.bottom);
    await expect(after.right).toBe(before.right);
    await expect(after.bottom).toBeLessThanOrEqual(500);
    await expect(navigation.contains(icon)).toBe(false);
  },
};

export const OfflineCheckStaysQuiet: Story = {
  args: {
    appUpdate: {
      check: fn<AppUpdate["check"]>(() => Promise.resolve(Result.fail({ kind: "check-failed" }))),
      download: succeed,
      install: succeed,
    },
    subscribeToCheckUpdate: subscribeToShortcut("u"),
  },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    await waitFor(() => expect(args.appUpdate?.check).toHaveBeenCalledOnce());
    await expect(canvas.queryByRole("status")).toBeNull();
    await userEvent.keyboard("{Alt>}u{/Alt}");
    await expect(await canvas.findByRole("status")).toHaveTextContent("Couldn’t check for updates");
    await userEvent.click(canvas.getByRole("button", { name: "Check Again" }));
    await waitFor(() => expect(args.appUpdate?.check).toHaveBeenCalledTimes(3));
  },
};

const emptyUpdateWorkspace = glassStationWorkspace();

export const UpdateAvailableInEmptyCampaign: Story = {
  args: {
    appUpdate: { check: available, download: succeed, install: succeed },
    subscribeToCheckUpdate: subscribeToShortcut("u"),
    workspace: {
      ...emptyUpdateWorkspace,
      async openLast() {
        const result = await emptyUpdateWorkspace.openLast();

        if (Result.isSuccess(result) && Option.isSome(result.value)) {
          return Result.succeed(Option.some({ ...result.value.value, notes: [] }));
        }

        return result;
      },
    },
  },
  beforeEach: () => setViewport(700, 500),
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole("heading", { name: "No notes yet" })).toBeVisible();
    await expect(await canvas.findByRole("button", { name: iconName })).toBeVisible();
    await expect(canvas.queryByRole("navigation", { name: "Campaign notes" })).toBeNull();
    await userEvent.keyboard("{Alt>}u{/Alt}");
    await userEvent.click(await canvas.findByRole("button", { name: "Download" }));
    await expect(await canvas.findByRole("button", { name: "Install and Restart" })).toBeVisible();
  },
};

const backgroundSave = glassStationWorkspace();

export const RevealBackgroundDraftBlockingRestart: Story = {
  args: {
    appUpdate: { check: available, download: succeed, install: fn(succeed) },
    workspace: {
      ...backgroundSave,
      async saveDraft(draft: DraftChanges) {
        if (draft.path === "Sessions/Signal Under Glass.md") {
          return Result.fail({ kind: "write-failed", message: "Disk unavailable." });
        }

        return backgroundSave.saveDraft(draft);
      },
    },
  },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    editor.focus();
    await userEvent.keyboard("Draft ");
    const link = await canvas.findByRole("link", { name: "The Relay Gallery" });
    await fireEvent.click(link, { metaKey: true });
    await expect(
      await canvas.findByRole("tab", { name: "The Relay Gallery", selected: true }),
    ).toBeVisible();

    await userEvent.click(await canvas.findByRole("button", { name: iconName }));
    await userEvent.click(await canvas.findByRole("button", { name: "Install and Restart" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Couldn’t save “Signal Under Glass” before restarting.",
    );
    await expect(args.appUpdate?.install).not.toHaveBeenCalled();
    await userEvent.click(canvas.getByRole("button", { name: "Open Note" }));
    await expect(
      await canvas.findByRole("tab", { name: "Signal Under Glass", selected: true }),
    ).toBeVisible();
    await expect(await canvas.findByRole("button", { name: "Retry" })).toBeVisible();
  },
};
