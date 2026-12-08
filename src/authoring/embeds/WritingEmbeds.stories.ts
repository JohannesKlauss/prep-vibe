import { EditorView } from "@codemirror/view";
import { Result } from "@praha/byethrow";
import type { Meta, StoryObj } from "@storybook/svelte-vite";
import { expect, waitFor } from "storybook/test";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import { commandClick, primaryModifier, setViewport } from "../../../test/writing-screen";
import type {
  CampaignWorkspace,
  DraftChanges,
  SaveOutcome,
} from "../../workspace/campaign-workspace";
import WritingScreen from "../../writing/WritingScreen.svelte";

const meta = {
  title: "Campaign/Writing Embeds",
  component: WritingScreen,
} satisfies Meta<typeof WritingScreen>;

export default meta;

export const InsertWithKeyboard: StoryObj<typeof meta> = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const mod = primaryModifier();
    const end = mod === "Meta" ? "{Meta>}{ArrowDown}{/Meta}" : "{Control>}{End}{/Control}";
    editor.focus();

    await userEvent.keyboard(`${end}{Enter}{Enter}/`);
    const commands = await canvas.findByRole("listbox", { name: "Insert" });
    await expect(editor).toHaveAttribute("aria-controls", commands.id);
    await expect(canvas.getByRole("option", { name: /^Embed/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.keyboard("{ArrowDown}");
    const activeOption = canvas.getByRole("option", { name: /^Wants and requests/ });
    await expect(activeOption).toHaveAttribute("aria-selected", "true");
    await expect(editor).toHaveAttribute("aria-activedescendant", activeOption.id);
    await userEvent.keyboard("{Escape}");
    await expect(commands).not.toBeInTheDocument();
    await expect(editor).toHaveFocus();
    await userEvent.keyboard("{Backspace}/wants{Enter}");
    await expect(canvas.getByRole("heading", { name: "Wants and requests" })).toBeVisible();
    await expect(getSelection()?.toString()).toBe("What do they want?");
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(canvas.queryByRole("heading", { name: "Wants and requests" })).toBeNull();

    await userEvent.keyboard("{Enter}{Enter}/read{Enter}");
    await expect(getSelection()?.toString()).toBe("Write what the party sees or hears.");
    await userEvent.keyboard("The lights go dark.");
    await expect(canvas.getByText("The lights go dark.")).toBeVisible();
    await userEvent.keyboard(`${end}{Enter}{Enter}/{Enter}`);
    const notes = await canvas.findByRole("combobox", { name: "Choose a note" });
    await waitFor(() => expect(notes).toHaveFocus());
    await userEvent.keyboard("relay custodian{Enter}");
    const contents = await canvas.findByRole("combobox", { name: "Choose what to embed" });
    await waitFor(() => expect(contents).toHaveFocus());
    await expect(canvas.getByRole("option", { name: /^Summary/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await userEvent.keyboard("{Enter}");
    await expect(await canvas.findByRole("complementary", { name: "Summary" })).toHaveTextContent(
      "Relay Custodian",
    );
    await expect(editor).toHaveFocus();

    await userEvent.keyboard("/{Enter}");
    await waitFor(() =>
      expect(canvas.getByRole("combobox", { name: "Choose a note" })).toHaveFocus(),
    );
    await userEvent.keyboard("the relay gallery{Enter}");
    await waitFor(() =>
      expect(canvas.getByRole("combobox", { name: "Choose what to embed" })).toHaveFocus(),
    );
    await userEvent.keyboard("access log");
    await canvas.findByRole("option", { name: /access log/i });
    await userEvent.keyboard("{Enter}");
    await expect(
      await canvas.findByRole("complementary", { name: "Linked block" }),
    ).toHaveTextContent(/access log/i);
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect(canvas.queryByRole("complementary", { name: "Linked block" })).toBeNull();
  },
};

const galleryPath = "Rooms/The Relay Gallery.md";
const galleryClue = "The access log shows a door opening one minute into the future.";

function anchorSave(
  saveGallery: (draft: DraftChanges, workspace: CampaignWorkspace) => Promise<SaveOutcome>,
) {
  const workspace = glassStationWorkspace();

  return {
    ...workspace,
    async saveDraft(draft: DraftChanges) {
      return draft.path === galleryPath
        ? saveGallery(draft, workspace)
        : workspace.saveDraft(draft);
    },
  };
}

async function startPassageSelection(
  editor: HTMLElement,
  keyboard: (keys: string) => Promise<void>,
) {
  const end =
    primaryModifier() === "Meta" ? "{Meta>}{ArrowDown}{/Meta}" : "{Control>}{End}{/Control}";

  editor.focus();
  await keyboard(`${end}{Enter}{Enter}/{Enter}`);
}

function currentSource(editor: HTMLElement) {
  const view = EditorView.findFromDOM(editor);

  if (!view) throw new Error("Missing mounted editor.");

  return view.state.sliceDoc();
}

export const RetryAfterSourceConflict: StoryObj<typeof meta> = {
  args: {
    workspace: anchorSave(async (draft, workspace) => {
      const loaded = await workspace.readNote(draft.workspace, draft.path);

      if (Result.isSuccess(loaded) && !loaded.value.markdownLf.includes("External update")) {
        const { markdownLf } = loaded.value;

        const changed = await workspace.saveDraft({
          ...draft,
          steps: [
            {
              changes: [
                {
                  fromUtf16: markdownLf.length,
                  toUtf16: markdownLf.length,
                  insertLf: "\nExternal update",
                  lineEndings: ["lf"],
                },
              ],
            },
          ],
        });

        if (Result.isSuccess(changed)) {
          return Result.fail({
            kind: "conflict",
            conflict: {
              id: crypto.randomUUID(),
              path: draft.path,
              externalMarkdown: markdownLf + "\nExternal update",
              draftMarkdown: markdownLf,
            },
          });
        }
      }

      return workspace.saveDraft(draft);
    }),
  },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await startPassageSelection(editor, userEvent.keyboard);
    await canvas.findByRole("combobox", { name: "Choose a note" });
    await userEvent.keyboard("the relay gallery{Enter}");
    await canvas.findByRole("combobox", { name: "Choose what to embed" });
    await userEvent.keyboard("access log");
    await canvas.findByRole("option", { name: /access log/i });
    const before = currentSource(editor);

    await userEvent.keyboard("{Enter}");
    await canvas.findByText(
      "The source has a save conflict. Open that note to review the changes, then retry.",
    );
    await expect(currentSource(editor)).toBe(before);
    await userEvent.keyboard("{Enter}");
    await expect(
      await canvas.findByRole("complementary", { name: "Linked block" }),
    ).toHaveTextContent(galleryClue);
    await expect(currentSource(editor).match(/::NoteEmbed\[Block\]/g)).toHaveLength(1);
  },
};

function deferred<Value>() {
  let resolve!: (value: Value) => void;

  const promise = new Promise<Value>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

const continueSave = deferred<void>();
const savingAnchor = deferred<DraftChanges>();

const staleHostWorkspace = anchorSave(async (draft, workspace) => {
  savingAnchor.resolve(draft);
  await continueSave.promise;

  return workspace.saveDraft(draft);
});

export const RetryAfterHostChanges: StoryObj<typeof meta> = {
  args: { workspace: staleHostWorkspace },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal at Glass Station" }));
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await startPassageSelection(editor, userEvent.keyboard);
    await canvas.findByRole("combobox", { name: "Choose a note" });
    await userEvent.keyboard("the relay gallery{Enter}");
    await canvas.findByRole("combobox", { name: "Choose what to embed" });
    await userEvent.keyboard("access log");
    await canvas.findByRole("option", { name: /access log/i });
    await userEvent.keyboard("{Enter}");
    const draft = await savingAnchor.promise;
    const view = EditorView.findFromDOM(editor)!;
    const position = currentSource(editor).indexOf("The receiver repeats");
    view.dispatch({ changes: { from: position, insert: "Meanwhile, " } });
    const changed = currentSource(editor);
    continueSave.resolve();

    await canvas.findByText("The insertion point changed. Type / to start again.");
    await expect(currentSource(editor)).toBe(changed);
    await userEvent.keyboard("{Escape}{Escape}{Escape}{Backspace}/{Enter}");
    await canvas.findByRole("combobox", { name: "Choose a note" });
    await userEvent.keyboard("the relay gallery{Enter}");
    await canvas.findByRole("combobox", { name: "Choose what to embed" });
    await userEvent.keyboard("access log");
    await canvas.findByRole("option", { name: /access log/i });
    await userEvent.keyboard("{Enter}");
    await expect(
      await canvas.findByRole("complementary", { name: "Linked block" }),
    ).toHaveTextContent(galleryClue);
    const source = await staleHostWorkspace.readNote(draft.workspace, draft.path);

    if (Result.isFailure(source)) throw new Error("Missing saved source note.");

    await expect(source.value.markdownLf.match(/<!-- prep-vibe:block /g)).toHaveLength(1);
    await expect(currentSource(editor).match(/::NoteEmbed\[Block\]/g)).toHaveLength(1);
  },
};

export const EmbedFromAnOpenSource: StoryObj<typeof meta> = {
  args: { workspace: glassStationWorkspace() },
  beforeEach: () => setViewport(1080),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Signal Under Glass" }));
    const sourceTab = await canvas.findByRole("tab", { name: "Signal Under Glass" });
    await commandClick(await canvas.findByRole("link", { name: "The Relay Gallery" }));
    const gallery = await canvas.findByRole("tab", { name: "The Relay Gallery", selected: true });
    const sourceEditor = await canvas.findByRole("textbox", { name: "Campaign note" });
    const view = EditorView.findFromDOM(sourceEditor)!;
    const clue = currentSource(sourceEditor).indexOf(galleryClue);
    view.dispatch({ changes: { from: clue, insert: "The updated clue. " } });

    await userEvent.click(sourceTab);
    const editor = await canvas.findByRole("textbox", { name: "Campaign note" });
    await startPassageSelection(editor, userEvent.keyboard);
    await canvas.findByRole("combobox", { name: "Choose a note" });
    await userEvent.keyboard("the relay gallery{Enter}");
    await canvas.findByRole("combobox", { name: "Choose what to embed" });
    await userEvent.keyboard("the updated clue");
    await canvas.findByRole("option", { name: /the updated clue/i });
    await userEvent.keyboard("{Enter}");

    const block = await canvas.findByRole("complementary", { name: "Linked block" });
    await expect(block).toHaveTextContent("The updated clue. " + galleryClue);
    await userEvent.click(gallery);
    await expect(currentSource(sourceEditor)).toMatch(
      /<!-- prep-vibe:block [^>]+ -->\nThe updated clue/,
    );
  },
};
