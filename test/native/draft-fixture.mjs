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
const draftPrefix = "\uFEFF---\r\n\nsecret: hidden\r---\n" + pfmHeader.trimEnd() + "\n";
const draftComment = "<!-- Preserve this comment. -->\n";
export const draftMetadata = draftPrefix + draftComment;

export const draftSource =
  draftPrefix +
  "\n# Draft Fidelity\r\n\n" +
  'café 🛰 [Signal](<../Rooms/The%20Relay%20Gallery.md> "Odd spelling")\r' +
  "Before\r\nAfter!\n::: unfamiliar &NotEqualTilde;\r" +
  draftComment;

export const formatFilename = "Writing Commands.md";
export const unicodeSelection = "e\u0301👩🏽‍🚀";

export const wrappedProse =
  "The relay crew heard " +
  unicodeSelection +
  " from the far side of the door. They compared the call sign with the crew manifest " +
  "and waited until the next signal made it through the glass.";

export const formatSource =
  "\uFEFF" +
  pfmHeader +
  wrappedProse +
  "\r\n\r\nRecall\r\n\r:::Callout[Relay hazard]\nKeep this directive.\n:::" +
  "\r\n\r\n1. Listen\n\n- Stay\r\n- Move\r\n\r\n- A\r\n  - B\r  - C\n- D\n\n```txt\nRaw\n```\n\n    - ";

export const richPasteFilename = "Clipboard Formats.md";
export const richPasteSource = "\uFEFF" + pfmHeader + "Relay [A] & B.\r\n\r\nPaste here\r\n\rTail";
