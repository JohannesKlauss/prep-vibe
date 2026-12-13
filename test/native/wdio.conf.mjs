import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { captureScreenshot, recordDesktop } from "../../tools/native-vm-capture.mjs";

import {
  draftFilename,
  draftSource,
  formatFilename,
  formatSource,
  richPasteFilename,
  richPasteSource,
  pfmHeader,
  sceneFilename,
  sceneSource,
} from "./draft-fixture.mjs";

let fixture;
let failedCaptures = 0;
let finishRecording;
const artifacts = process.env.PREP_VIBE_NATIVE_ARTIFACTS;

export function captureTestArtifact(filename) {
  if (!artifacts) return;

  try {
    captureScreenshot(join(artifacts, filename));
  } catch (error) {
    console.warn("Could not capture the guest desktop.", error);
  }
}

export const application = resolve(
  "src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Prep Vibe Native Test.app/Contents/MacOS/prep-vibe",
);

export const config = {
  runner: "local",
  framework: "mocha",
  reporters: ["spec"],
  specs: [new URL("./campaign.e2e.mjs", import.meta.url).pathname],
  maxInstances: 1,
  logLevel: "warn",
  capabilities: [
    {
      browserName: "tauri",
      "tauri:options": {
        application,
      },
    },
  ],
  services: [["@wdio/tauri-service", { driverProvider: "embedded" }]],
  mochaOpts: { timeout: 60_000 },
  onPrepare() {
    fixture = mkdtempSync(join(tmpdir(), "prep-vibe-native-"));
    const campaign = join(fixture, "Glass Station");
    const outside = join(fixture, "Outside.md");
    cpSync(new URL("../fixtures/glass-station", import.meta.url), campaign, { recursive: true });
    writeFileSync(join(campaign, "Sessions", draftFilename), draftSource);
    writeFileSync(join(campaign, "Sessions", formatFilename), formatSource);
    writeFileSync(join(campaign, "Sessions", richPasteFilename), richPasteSource);
    writeFileSync(join(campaign, "Sessions", "Clipboard Lists.md"), pfmHeader + "Paste here");
    writeFileSync(
      join(campaign, "Sessions", "Numbered Lists.md"),
      pfmHeader +
        ["9. First", "10. Second", "    1)  Nested", "\n- [ ] Open task", "  - [x] Checked task"]
          .map((start) => `${start}${" the crew follows the signal".repeat(7)}.`)
          .join("\n"),
    );
    writeFileSync(join(campaign, "Sessions", "Clipboard Structure.md"), pfmHeader + "leftright");
    writeFileSync(
      join(campaign, "Sessions", "Transmission Log.md"),
      `${pfmHeader}# The Transmission

## Opening Beat

### The Custodian

#### The Receiver

##### If the Gallery Stays Sealed

###### Last Line in the Log
`,
    );
    writeFileSync(join(campaign, "Sessions", sceneFilename), sceneSource);
    writeFileSync(join(campaign, "Sessions", "Overlapping Saves.md"), pfmHeader + "Opening");
    writeFileSync(join(campaign, "Sessions", "Paste.md"), pfmHeader + "Start");

    for (const name of [
      "Retry Draft",
      "External Choice",
      "Prep Vibe Choice",
      "Unconfirmed Choice",
    ]) {
      writeFileSync(
        join(campaign, "Sessions", `${name}.md`),
        `\uFEFF${pfmHeader}Opening\r\nSecond\rThird`,
      );
    }

    writeFileSync(
      join(campaign, "Sessions", "Self Preview.md"),
      `${pfmHeader}Opening\n\n<NpcStatBlock label="Self card" note="Self%20Preview.md" />`,
    );
    writeFileSync(outside, "# Outside campaign");
    symlinkSync(outside, join(campaign, "Escaping note.md"));
    process.env.PREP_VIBE_NATIVE_TEST_DIR = fixture;

    if (artifacts) {
      finishRecording = recordDesktop(join(artifacts, "native-tests.mov"));
    }
  },
  afterTest(_test, _context, { passed }) {
    if (!passed) captureTestArtifact(`failure-${++failedCaptures}.png`);
  },
  async onComplete() {
    if (finishRecording) {
      try {
        await finishRecording();
      } catch (error) {
        console.warn("Could not record the guest desktop.", error);
      }
    }

    if (fixture) {
      rmSync(fixture, { recursive: true, force: true });
    }
  },
};
