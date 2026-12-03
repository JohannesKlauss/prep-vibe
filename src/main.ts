import { listen } from "@tauri-apps/api/event";
import { mount } from "svelte";
import "./station-dark.css";
import WritingScreen from "./WritingScreen.svelte";
import { createCampaignWorkspace } from "./tauri-workspace";

const target = document.getElementById("app");

if (target) {
  mount(WritingScreen, {
    target,
    props: {
      workspace: createCampaignWorkspace(),
      subscribeToOpenFolder: (openFolder: () => void) => listen("open-folder", openFolder),
      subscribeToToggleRail: (toggleRail: () => void) => listen("toggle-notes-rail", toggleRail),
    },
  });
}
