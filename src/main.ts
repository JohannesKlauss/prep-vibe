import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mount } from "svelte";
import "./ui/station-dark.css";
import * as v from "valibot";
import { campaignKey, type CampaignKey, type DraftChanges } from "./workspace/campaign-workspace";
import { editorMenuAction, type EditorMenuAction } from "./writing/editor/editor-menu";
import { nativeGoCommand, type NativeGoCommand } from "./writing/navigation/go-command";
import { createAppUpdate } from "./updates/tauri-update";
import WritingScreen from "./writing/WritingScreen.svelte";
import { createCampaignWorkspace } from "./workspace/tauri-workspace";

const target = document.getElementById("app");

for (const type of ["dragover", "drop"] as const) {
  window.addEventListener(type, (event) => {
    const transfer = event.dataTransfer;

    if (!event.defaultPrevented && transfer?.types.includes("Files")) {
      transfer.dropEffect = "none";
      event.preventDefault();
    }
  });
}

if (target) {
  mount(WritingScreen, {
    target,
    props: {
      workspace: createCampaignWorkspace(),
      nativeTitleBar: /Mac/.test(navigator.platform),
      appUpdate: createAppUpdate(),
      subscribeToCheckUpdate: (check: () => void) => listen("check-update", check),
      subscribeToOpenFolder: (openFolder: () => void) => listen("open-folder", () => openFolder()),
      subscribeToOpenRecent: (openRecent: (key: CampaignKey) => void) =>
        listen("open-recent", ({ payload }) => {
          const key = v.safeParse(campaignKey, payload);

          if (key.success) openRecent(key.output);
        }),
      subscribeToNewNote: (newNote: () => void) => listen("new-note", newNote),
      subscribeToExportPdf: (exportPdf: () => void) => listen("export-pdf", exportPdf),
      requestExit: (discard?: readonly Pick<DraftChanges, "workspace" | "path">[]) =>
        invoke<void>("close_after_flush", { discard }),
      subscribeToClose: (close: () => void) => listen("check-close", close),
      subscribeToUndo: (undo: () => void) =>
        listen("undo", undo, { target: { kind: "WebviewWindow", label: "main" } }),
      subscribeToRedo: (redo: () => void) =>
        listen("redo", redo, { target: { kind: "WebviewWindow", label: "main" } }),
      subscribeToEditorMenu: (run: (action: EditorMenuAction) => void) =>
        listen(
          "editor-menu",
          ({ payload }) => {
            const action = v.safeParse(editorMenuAction, payload);

            if (action.success) {
              run(action.output);
            }
          },
          { target: { kind: "WebviewWindow", label: "main" } },
        ),
      subscribeToGo: (run: (command: NativeGoCommand) => void) =>
        listen(
          "go-command",
          ({ payload }) => {
            const command = v.safeParse(nativeGoCommand, payload);

            if (command.success) {
              run(command.output);
            }
          },
          { target: { kind: "WebviewWindow", label: "main" } },
        ),
      subscribeToToggleRail: (toggleRail: () => void) => listen("toggle-notes-rail", toggleRail),
      subscribeToToggleReading: (toggleReading: () => void) =>
        listen("toggle-reading", toggleReading),
    },
  });
}
