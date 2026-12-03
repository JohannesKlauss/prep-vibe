import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  draftFilename,
  draftSource,
  singleLineFilename,
  singleLineSource,
} from "./draft-fixture.mjs";

let fixture;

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
        application: resolve(
          "src-tauri/target/aarch64-apple-darwin/release/bundle/macos/Prep Vibe Native Test.app/Contents/MacOS/prep-vibe",
        ),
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
    writeFileSync(join(campaign, "Sessions", singleLineFilename), singleLineSource);
    writeFileSync(join(campaign, "Sessions", "Ending Choice.md"), "Prior\rBeforeAfter!\nNext");
    writeFileSync(join(campaign, "Sessions", "Overlapping Saves.md"), "Opening");
    writeFileSync(join(campaign, "Sessions", "Paste.md"), "Start");
    writeFileSync(outside, "# Outside campaign");
    symlinkSync(outside, join(campaign, "Escaping note.md"));
    process.env.PREP_VIBE_NATIVE_TEST_DIR = fixture;
  },
  onComplete() {
    if (fixture) {
      rmSync(fixture, { recursive: true, force: true });
    }
  },
};
