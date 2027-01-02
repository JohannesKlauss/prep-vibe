import { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fn, waitFor } from "storybook/test";
import {
  glassStationWorkspace,
  glassStationWorkspaceWithNote,
} from "../../../test/glass-station-workspace";
import { primaryModifier, selectNodeText, setViewport } from "../../../test/writing-screen";
import type { CampaignWorkspace } from "../../workspace/campaign-workspace";
import { pfmMarker } from "../../authoring/pfm/note-protection";
import WritingScreen from "../WritingScreen.svelte";

const meta = {
  title: "Campaign/Link editing",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

const testMarker = `${pfmMarker}\n\n`;

function linkEditingWorkspace(...paragraphs: string[]): CampaignWorkspace {
  const workspace = glassStationWorkspace();
  const markdownLf = testMarker + paragraphs.join("\n\n");

  return {
    ...workspace,
    async openDraft(handle, path) {
      const opened = await workspace.readNote(handle, path);

      if (Result.isFailure(opened)) return opened;

      return Result.succeed({
        kind: "ready",
        snapshot: {
          ...opened.value,
          markdownLf,
          lineEndings: Array.from(markdownLf.matchAll(/\n/g), () => "lf" as const),
        },
      });
    },
  };
}

export const NavigateAndBreakLink: Story = {
  args: {
    workspace: linkEditingWorkspace(
      "Before [Roter Weg](<../Factions/Roter%20Weg.md>) after.",
      "See [**Bold**](<../Factions/Roter%20Weg.md>) next.",
      "[one](a)[two](b)",
      "[a **bc** d](a)",
      "[a \\] b](a)",
      "[a **\\]b**](a)",
    ),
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

const adjacentDeletionCases = [
  { before: "[ab](u)**cd**", after: "[ab](u)**d**", caret: 3, key: "Delete" },
  { before: "[ef](u)\\]x", after: "[ef](u)x", caret: 3, key: "Delete" },
  { before: "**gh**[ij](u)", after: "**g**[ij](u)", caret: 7, key: "Backspace" },
  { before: "x\\][kl](u)", after: "x[kl](u)", caret: 4, key: "Backspace" },
  { before: "[mn](u)**\\]o**", after: "[mn](u)**o**", caret: 3, key: "Delete" },
];

export const DeleteBesideLink: Story = {
  args: { workspace: linkEditingWorkspace(...adjacentDeletionCases.map(({ before }) => before)) },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const view = EditorView.findFromDOM(editor);

    if (!view) throw new Error("Missing editor view.");

    editor.focus();

    for (const { before, caret, key } of adjacentDeletionCases) {
      const start = view.state.sliceDoc().indexOf(before);
      view.dispatch({ selection: { anchor: start + caret } });
      await userEvent.keyboard(`{${key}}`);
    }

    await expect(view.state.sliceDoc()).toBe(
      testMarker + adjacentDeletionCases.map(({ after }) => after).join("\n\n"),
    );
  },
};

function pauseDestinationSave(fail = false, workspace = glassStationWorkspace()) {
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

const failedSelectionSave = pauseDestinationSave(
  true,
  glassStationWorkspaceWithNote("Rooms/The Relay Gallery.md", (source) =>
    source.replace("# The Relay Gallery", "# The Relay Gallery\n<!-- hidden -->\n"),
  ),
);

export const ReplaceSelectionAfterFailedReturn: Story = {
  args: { workspace: failedSelectionSave.workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    const { destination, returnShortcut } = await followGallery({ canvas, userEvent });
    const mod = primaryModifier();
    await userEvent.keyboard(`{End}!{${mod}>}a{/${mod}}${returnShortcut}X`);
    await waitFor(() => expect(args.workspace.saveDraft).toHaveBeenCalledOnce());
    failedSelectionSave.finish();

    await expect(await canvas.findByRole("alert")).toHaveTextContent("Couldn’t save changes.");
    await waitFor(() => expect(destination).toHaveTextContent(/^The Relay Gallery X$/));
    await userEvent.keyboard("Y");
    await waitFor(() => expect(destination).toHaveTextContent(/^The Relay Gallery XY$/));
  },
};

export const KeepTypingWhenDestinationIsProtected: Story = {
  args: { workspace: protectedReturnSave.workspace },
  beforeEach: () => setViewport(1080),
  play: async ({ args, canvas, userEvent }) => {
    const { destination, returnShortcut } = await followGallery({ canvas, userEvent });
    const mod = primaryModifier();
    await userEvent.keyboard(`{End}!{${mod}>}{Shift>}{Home}{/Shift}{/${mod}}${returnShortcut}X`);
    await waitFor(() => expect(args.workspace.saveDraft).toHaveBeenCalledOnce());
    protectedReturnSave.finish();

    const retained = await canvas.findByRole("textbox", { name: "Copy the typing from Return" });
    await expect(retained).toHaveValue("X");
    await expect(destination).toHaveTextContent("The Relay Gallery!");
  },
};
