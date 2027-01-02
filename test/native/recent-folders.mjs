import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchFixture } from "./webdriver-fixture.mjs";

export function registerRecentFoldersSuite() {
  it("switches campaigns through File → Open Recent and keeps the current note for a missing folder", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-recent-"));
    const first = join(fixture, "Glass Station");
    const second = join(fixture, "Outpost & Dock");
    const profile = join(fixture, "isolated-state");
    let app;

    try {
      mkdirSync(first);
      mkdirSync(second);
      mkdirSync(profile);
      writeFileSync(join(first, "Signal.md"), "First campaign");
      writeFileSync(join(second, "Dispatch.md"), "Second campaign");
      const history = join(profile, "last-campaign.json");
      writeFileSync(history, JSON.stringify(realpathSync(second)));
      app = await launchFixture(fixture);
      const { client } = app;

      const openRecent = (title) =>
        client.execute(
          (path) =>
            window.__TAURI_INTERNALS__.invoke("perform_test_file_item", {
              submenu: "Open Recent",
              title: path,
            }),
          title,
        );

      await client.$("button=Dispatch").waitForDisplayed();
      await client.execute(() =>
        window.__TAURI_INTERNALS__.invoke("perform_test_file_item", {
          title: "Open Campaign Folder…",
        }),
      );
      await client.$("button=Signal").waitForDisplayed();
      await openRecent(realpathSync(second));
      await client.$("button=Dispatch").waitForDisplayed();
      await client.$("button=Dispatch").click();
      await expect(client.$(".cm-content")).toHaveText(expect.stringContaining("Second campaign"));
      expect(JSON.parse(readFileSync(history, "utf8"))).toEqual([
        realpathSync(second),
        realpathSync(first),
      ]);

      const missing = realpathSync(first);
      renameSync(first, join(fixture, "Moved"));
      await openRecent(missing);
      await expect(client.$('[role="alert"]')).toHaveText(
        expect.stringContaining("campaign folder"),
      );
      await expect(client.$(".cm-content")).toHaveText(expect.stringContaining("Second campaign"));
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
