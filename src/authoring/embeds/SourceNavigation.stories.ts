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
    await userEvent.keyboard(" Updated.");

    const clue = "The access log shows a door opening one minute into the future.";

    await expect(source).toHaveTextContent(clue + " Updated.");
    await userEvent.click(canvas.getByRole("tab", { name: "Signal at Glass Station" }));
    const link = await canvas.findByRole("link", { name: "Open source note: The Relay Gallery" });
    const embed = await canvas.findByRole("complementary", { name: "Linked block" });

    await expect(embed.querySelector("blockquote pre code")).toHaveTextContent(clue + " Updated.");
    await userEvent.click(link);
    await canvas.findByRole("tab", { name: "The Relay Gallery", selected: true });
    await waitFor(() => expect(source).toHaveFocus());
    await userEvent.keyboard(" Confirmed.");

    await expect(source).toHaveTextContent(clue + " Updated. Confirmed.");

    await userEvent.click(canvas.getByRole("tab", { name: "Signal at Glass Station" }));
    await commandClick(await canvas.findByRole("link", { name: "Read the relay reference" }));
    await waitFor(() => expect(source).toHaveFocus());
    await userEvent.keyboard("Read ");

    await expect(source).toHaveTextContent("Read Station Command");
    await expect(canvas.getByRole("link", { name: /^Station Command$/ })).toHaveAttribute(
      "data-note-path",
      "Factions/Station Command.md",
    );

    await userEvent.click(canvas.getByRole("tab", { name: "Signal at Glass Station" }));
    await commandClick(await canvas.findByRole("link", { name: "Open the relay task" }));
    await waitFor(() => expect(source).toHaveFocus());
    await userEvent.keyboard("Check the relay");

    await expect(source).toHaveTextContent("Check the relay");
    await expect(canvas.getByRole("checkbox", { name: "Task completed" })).toBeVisible();
  },
};
