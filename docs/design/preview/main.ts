import { mount } from "svelte";
import { Result } from "@praha/byethrow";
import * as v from "valibot";
import WritingScreen from "../../../src/writing/WritingScreen.svelte";
import { notePath } from "../../../src/workspace/campaign-workspace";
import { glassStationWorkspaceWithNote } from "../../../test/glass-station-workspace";
import { makeRandomTable } from "../../../src/authoring/random-tables/random-table";
import {
  randomTableSource,
  randomTableStarter,
} from "../../../src/authoring/random-tables/random-table-markdown";
import "../../../src/ui/station-dark.css";
import "./window.css";

const target = document.getElementById("app");
const scene = v.parse(notePath, "Sessions/Signal at Glass Station.md");
const gallery = v.parse(notePath, "Rooms/The Relay Gallery.md");

const sample = makeRandomTable({
  name: "Relay disturbances",
  die: 12,
  columns: 3,
  entries: [
    "Lights blink", "Crew echo", "Glass chimes", "Static rain",
    "Clock skips", "Door clicks", "Ghost signal", "Cold mist",
    "Soft knock", "Log repeats", "Map shifts", "White flash",
  ],
});

if (target && Result.isSuccess(sample)) {
  const sampleSource = randomTableSource(sample.value);

  mount(WritingScreen, {
    target,
    props: {
      workspace: glassStationWorkspaceWithNote(scene, (source) =>
        source
          .replace("# Signal at Glass Station\n\n", "")
          .replace("## Opening Beat", `${sampleSource}\n\n${randomTableStarter}\n\n## Opening Beat`),
      ),
      nativeTitleBar: true,
      initialTabLayout: {
        tabs: [
          { kind: "note", path: gallery },
          { kind: "note", path: scene },
        ],
        active: { kind: "note", path: scene },
      },
    },
  });
}
