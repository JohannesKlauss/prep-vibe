import { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect } from "storybook/test";
import { glassStationWorkspace } from "../test/glass-station-workspace";
import { primaryModifier, selectNodeText } from "../test/writing-screen";
import type { CampaignWorkspace } from "./campaign-workspace";
import { pfmMarker } from "./note-protection";
import WritingScreen from "./WritingScreen.svelte";

const meta = {
  title: "Campaign/Link editing",
  component: WritingScreen,
  args: { workspace: glassStationWorkspace() },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

const testMarker = `${pfmMarker}\n\n`;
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
