import { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect } from "storybook/test";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import { primaryModifier, selectNodeText } from "../../../test/writing-screen";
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
