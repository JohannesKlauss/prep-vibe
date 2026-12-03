import { readFileSync } from "node:fs";

export const pfmHeader = "<!-- prep-vibe: pfm-v1 -->\n\n";
export const sceneFilename = "Signal Under Glass.md";

export const sceneSource =
  "\uFEFF" +
  readFileSync(
    new URL(`../fixtures/glass-station/Sessions/${sceneFilename}`, import.meta.url),
    "utf8",
  )
    .replace("# Signal Under Glass\n", "# Signal Under Glass\r\n")
    .replace("side of the door.\n", "side of the door.\r");

export const draftFilename = "Draft Fidelity.md";

export const draftSource =
  "\uFEFF---\r\n\nsecret: hidden\r---\n" +
  pfmHeader +
  "# Draft Fidelity\r\n\n" +
  'café 🛰 [Signal](<../Rooms/The%20Relay%20Gallery.md> "Odd spelling")\r' +
  "Before\r\nAfter!\n::: unfamiliar &NotEqualTilde;\r<!-- Preserve this comment. -->\n";
