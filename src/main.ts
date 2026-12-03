import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mount } from "svelte";
import "./station-dark.css";
import * as v from "valibot";
import { editorMenuAction, type EditorMenuAction } from "./editor-menu";
import WritingScreen from "./WritingScreen.svelte";
import { createCampaignWorkspace } from "./tauri-workspace";

const target = document.getElementById("app");

if (target) {
  mount(WritingScreen, {
    target,
    props: {
      workspace: createCampaignWorkspace(),
      subscribeToOpenFolder: (openFolder: () => void) => listen("open-folder", openFolder),
      requestExit: () => invoke<void>("close_after_flush"),
      subscribeToClose: (close: () => void) => listen("check-close", close),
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
      subscribeToToggleRail: (toggleRail: () => void) => listen("toggle-notes-rail", toggleRail),
    },
  });
}
