import { mount } from "svelte";
import * as v from "valibot";
import WritingScreen from "../../../src/WritingScreen.svelte";
import { notePath } from "../../../src/campaign-workspace";
import { glassStationWorkspace } from "../../../test/glass-station-workspace";
import "../../../src/station-dark.css";
import "./window.css";

const target = document.getElementById("app");
const scene = v.parse(notePath, "Sessions/Signal at Glass Station.md");
const gallery = v.parse(notePath, "Rooms/The Relay Gallery.md");

if (target) {
  mount(WritingScreen, {
    target,
    props: {
      workspace: glassStationWorkspace(),
      nativeTitleBar: true,
      initialTabLayout: {
        tabs: [
          { path: gallery, format: "pfm" },
          { path: scene, format: "pfm" },
        ],
        active: scene,
      },
    },
  });
}
