import { Result } from "@praha/byethrow";
import { Option } from "byenull";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, fn, screen, within } from "storybook/test";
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

const cleanupSave = fn<CampaignWorkspace["saveDraft"]>(async (draft) => {
  const saved = await cleanupWorkspace.saveDraft(draft);

  if (Result.isFailure(saved)) return saved;

  if (draft.path === "B.md")
    return Result.fail({ kind: "recovery-needed", message: unconfirmedSave });

  return Result.succeed({ ...saved.value, recoveryWarning });
});

export const UnconfirmedCleanupReportsSavedWarnings: Story = {
  args: { workspace: { ...cleanupWorkspace, saveDraft: cleanupSave } },
  beforeEach: () => setViewport(1280),
  play: async ({ canvas, userEvent }) => {
    const gate = await canvas.findByRole("button", { name: "Gate" });
    gate.focus();
    await userEvent.keyboard("{Backspace}");
    const preview = within(await screen.findByRole("alertdialog", { name: "Delete Gate?" }));

    await userEvent.click(await preview.findByRole("button", { name: "Move to Trash" }));
    const stopped = await screen.findByRole("alertdialog", { name: "Backlink cleanup stopped" });

    await expect(stopped).toHaveTextContent(unconfirmedSave);
    await expect(stopped).toHaveTextContent("Check the affected notes for remaining backlinks.");
    const affected = within(stopped).getByRole("list", { name: "Affected notes" });
    await expect(
      within(affected)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["B.md", "C.md"]);
    await expect(cleanupSave.mock.calls.map(([request]) => request.path)).toEqual(["A.md", "B.md"]);

    await userEvent.click(within(stopped).getByRole("button", { name: "Close" }));
    await expect(await canvas.findByText(`A.md. ${recoveryWarning}`)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Gate" })).toBeNull();
  },
};
