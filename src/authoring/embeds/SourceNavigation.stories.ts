import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor } from "storybook/test";
import { sourceNavigationWorkspace } from "../../../test/glass-station-workspace";
import { commandClick, primaryModifier, setViewport } from "../../../test/writing-screen";
import WritingScreen from "../../writing/WritingScreen.svelte";

const meta = {
  title: "Campaign/Source Navigation",
  component: WritingScreen,
} satisfies Meta<typeof WritingScreen>;

export default meta;

export const EditLinkedSource: StoryObj<typeof meta> = {
  args: { workspace: sourceNavigationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const host = await canvas.findByRole("textbox", { name: "Campaign note" });

    const end =
      primaryModifier() === "Meta" ? "{Meta>}{ArrowDown}{/Meta}" : "{Control>}{End}{/Control}";

    host.focus();
    await userEvent.keyboard(end);

    await commandClick(await canvas.findByRole("link", { name: "Read the access log" }));
    await canvas.findByRole("tab", { name: "The Relay Gallery", selected: true });
    const source = await canvas.findByRole("textbox", { name: "Campaign note" });
    await waitFor(() => expect(source).toHaveFocus());
    await userEvent.keyboard("Updated. ");

    await expect(source).toHaveTextContent("Updated. The access log shows");
    await userEvent.click(canvas.getByRole("tab", { name: "Signal at Glass Station" }));
    const link = await canvas.findByRole("link", { name: "Open source note: The Relay Gallery" });
    const embed = await canvas.findByRole("complementary", { name: "Linked block" });

    await expect(embed.querySelector("pre code")).toHaveTextContent(
      "Updated. The access log shows",
    );
    await userEvent.click(link);
    await canvas.findByRole("tab", { name: "The Relay Gallery", selected: true });
    await waitFor(() => expect(source).toHaveFocus());
    await userEvent.keyboard("Confirmed. ");

    await expect(source).toHaveTextContent("Confirmed. Updated. The access log shows");
  },
};
