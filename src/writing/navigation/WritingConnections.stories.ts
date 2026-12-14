import { Result } from "@praha/byethrow";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, within } from "storybook/test";
import { glassStationWorkspaceFromNotes } from "../../../test/glass-station-workspace";
import { setViewport } from "../../../test/writing-screen";
import type { CampaignWorkspace } from "../../workspace/campaign-workspace";
import WritingScreen from "../WritingScreen.svelte";

const workspace = glassStationWorkspaceFromNotes(
  new Map([
    ["Relay.md", "The relay is online."],
    ["Station.md", "[Check the relay](Relay.md)."],
    ["Archive.md", "[Previous relay logs](Relay.md)."],
  ]),
);

let stationReadable = false;

const meta = {
  title: "Campaign/Note connections",
  component: WritingScreen,
  args: {
    workspace: {
      ...workspace,
      openDraft: workspace.openDraft.bind(workspace),
      async readNote(handle, path) {
        if (path === "Station.md" && !stationReadable) {
          return Result.fail({ kind: "note-unavailable", message: "Station is unavailable." });
        }

        return workspace.readNote(handle, path);
      },
    } satisfies CampaignWorkspace,
  },
} satisfies Meta<typeof WritingScreen>;

export default meta;

type Story = StoryObj<typeof meta>;

export const RetryUnavailableBacklink: Story = {
  beforeEach: async () => {
    stationReadable = false;
    await setViewport(1080);
  },
  play: async ({ canvas, userEvent }) => {
    const rail = await canvas.findByRole("navigation", { name: "Campaign notes" });
    await userEvent.click(within(rail).getByRole("button", { name: "Relay" }));

    const sidebar = await canvas.findByRole("complementary", { name: "Note connections" });
    await expect(within(sidebar).getByRole("button", { name: "Open Archive" })).toBeVisible();
    await expect(within(sidebar).queryByRole("button", { name: "Open Station" })).toBeNull();

    const toggle = canvas.getByRole("button", { name: "Connections sidebar" });
    await userEvent.click(toggle);
    await expect(canvas.queryByRole("complementary", { name: "Note connections" })).toBeNull();

    stationReadable = true;
    await userEvent.click(toggle);
    await expect(await canvas.findByRole("button", { name: "Open Station" })).toBeVisible();
  },
};
