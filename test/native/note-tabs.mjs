import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Key } from "webdriverio";
import { pfmHeader } from "./draft-fixture.mjs";
import { commandClick, launchFixture, selectLines, toggleReading } from "./webdriver-fixture.mjs";

export function registerNoteTabsSuite() {
  it("opens sidebar notes in a new tab with Command-click", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-sidebar-tabs-"));
    const root = join(fixture, "Glass Station");
    mkdirSync(root);

    for (const title of ["Draft", "Archive", "Gallery"]) {
      writeFileSync(join(root, `${title}.md`), `${pfmHeader}# ${title}`);
    }

    let app;

    try {
      app = await launchFixture(fixture);
      const { client } = app;
      const railNote = (title) => `button[data-rail-note="${title}.md"]`;
      const activeTab = '[role="tab"][aria-selected="true"] .tab-label';
      const tabTitles = () => client.$$('[role="tab"] .tab-label').map((tab) => tab.getText());

      const open = client.$('.start button[aria-disabled="false"]');
      await open.waitForDisplayed();
      await open.click();
      await client.$(railNote("Draft")).click();
      await expect(client.$(activeTab)).toHaveText("Draft");
      await client.$(railNote("Archive")).click();
      await expect(client.$(activeTab)).toHaveText("Archive");
      expect(await tabTitles()).toEqual(["Archive"]);

      await commandClick(client, railNote("Gallery"));
      await client.waitUntil(async () => (await client.$(activeTab).getText()) === "Gallery");
      expect(await tabTitles()).toEqual(["Archive", "Gallery"]);

      await commandClick(client, railNote("Archive"));
      await client.waitUntil(async () => (await client.$(activeTab).getText()) === "Archive");
      expect(await tabTitles()).toEqual(["Archive", "Gallery"]);
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("keeps background writes and recovery attached to their own tab in WKWebView", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-tabs-"));
    const root = join(fixture, "Glass Station");
    const rooms = join(root, "Rooms");
    const origin = join(root, "Tab Draft.md");
    const destination = join(rooms, "Tab Gallery.md");
    const recovery = join(fixture, "isolated-state", "recovery");
    const pause = join(fixture, "pause-save");
    const paused = join(fixture, "save-paused");
    const draftSource = `${pfmHeader}# Tab Draft\n\nOrigin\n\n[Gallery](Rooms/Tab%20Gallery.md)`;
    const gallerySource = `${pfmHeader}# Tab Gallery\n\nDestination`;
    const activeEditor = ".editor-session:not([inert]) .cm-content";
    const selection = '[role="tab"][aria-selected="true"] .tab-label';

    mkdirSync(rooms, { recursive: true });
    writeFileSync(origin, draftSource);
    writeFileSync(destination, gallerySource);
    let app;

    try {
      app = await launchFixture(fixture);
      const { client } = app;

      const expectActiveTab = (title) =>
        client.waitUntil(async () => (await client.$(selection).getText()) === title, {
          timeoutMsg: `Expected active tab: ${title}`,
        });

      const open = client.$("button=Open Campaign Folder…");
      await client.waitUntil(async () => (await open.getAttribute("aria-disabled")) === "false");
      await open.click();
      await client.$("button=Tab Draft").click();
      await client.$(activeEditor).$(".cm-line=Origin").waitForDisplayed();

      writeFileSync(pause, "");
      await selectLines("Origin", 6, { client });
      await client.keys("A");
      await client.waitUntil(() => existsSync(paused));
      await commandClick(client, `${activeEditor} [data-note-path]`);
      await expectActiveTab("Tab Gallery");
      await selectLines("Destination", 11, { client });
      await client.keys("B");
      unlinkSync(pause);
      await client.waitUntil(
        () =>
          readFileSync(origin, "utf8") === draftSource.replace("Origin", "OriginA") &&
          readFileSync(destination, "utf8") ===
            gallerySource.replace("Destination", "DestinationB"),
      );

      if (existsSync(recovery)) {
        renameSync(recovery, `${recovery}-saved`);
      }

      writeFileSync(recovery, "blocks recovery directory creation");
      chmodSync(rooms, 0o555);
      await selectLines("DestinationB", 12, { client });
      await client.keys("D");
      await client.keys([Key.Command, "w"]);
      await expect(client.$("[role=alert]")).toHaveText(
        "Couldn’t save or recover “Tab Gallery”. Its tab is still open.",
      );
      await expectActiveTab("Tab Gallery");
      await expect(client.$(activeEditor)).toHaveText(expect.stringContaining("DestinationBD"));
      unlinkSync(recovery);
      await client.$("button=Retry").click();
      await expectActiveTab("Tab Draft");
      expect(readFileSync(destination, "utf8")).toBe(
        gallerySource.replace("Destination", "DestinationB"),
      );

      chmodSync(rooms, 0o755);
      await toggleReading(client);
      await commandClick(client, ".note-reader [data-note-path]");
      await expect(client.$('//*[@role="alert" and contains(., "Tab Gallery.md")]')).toHaveText(
        expect.stringContaining("Recovery copy"),
      );
      await expectActiveTab("Tab Draft");
      expect(readFileSync(destination, "utf8")).toBe(
        gallerySource.replace("Destination", "DestinationB"),
      );
    } finally {
      app?.child.kill();
      await app?.exited;
      chmodSync(rooms, 0o755);
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it("restores tab order and selection after relaunch and drops deleted notes", async () => {
    const fixture = mkdtempSync(join(tmpdir(), "prep-vibe-tab-layout-"));
    const root = join(fixture, "Glass Station");
    const gallery = join(root, "Gallery.md");
    const selected = '[role="tab"][aria-selected="true"] .tab-label';
    const activeEditor = ".editor-session:not([inert])";

    mkdirSync(root);
    writeFileSync(
      join(root, "Draft.md"),
      `${pfmHeader}# Draft\n\n[Gallery](Gallery.md) and [Archive](Archive.md)`,
    );
    writeFileSync(gallery, "# Gallery");
    writeFileSync(join(root, "Archive.md"), pfmHeader + "# Archive");

    let app;

    try {
      app = await launchFixture(fixture);
      const { client } = app;
      const open = client.$("button=Open Campaign Folder…");
      await client.waitUntil(async () => (await open.getAttribute("aria-disabled")) === "false");
      await open.click();
      await client.$("button=Draft").click();
      await commandClick(client, '.cm-content [data-note-path="Gallery.md"]');
      await client.waitUntil(async () => (await client.$(selected).getText()) === "Gallery");
      await client.keys([Key.Command, "1"]);
      await commandClick(client, '.cm-content [data-note-path="Archive.md"]');
      await client.waitUntil(async () => (await client.$(selected).getText()) === "Archive");
      await client.keys([Key.Command, "2"]);
      await client.waitUntil(async () => (await client.$(selected).getText()) === "Gallery");

      // WebKit batches localStorage writes. Relaunch after the saved layout has time to reach disk.
      await client.pause(3_000);
      await client.closeWindow().catch(() => undefined);
      expect(await app.exited).toEqual([0, null]);

      app = await launchFixture(fixture);
      const restored = app.client;
      const restoredEditor = restored.$(activeEditor);
      await restoredEditor.waitForDisplayed();
      await restoredEditor.$(".cm-line=Gallery").waitForDisplayed();
      expect(await restored.$$('[role="tab"] .tab-label').map((tab) => tab.getText())).toEqual([
        "Draft",
        "Gallery",
        "Archive",
      ]);
      await expect(restored.$(selected)).toHaveText("Gallery");
      await restored.closeWindow().catch(() => undefined);
      expect(await app.exited).toEqual([0, null]);

      unlinkSync(gallery);
      app = await launchFixture(fixture);
      const afterDeletion = app.client;
      const remainingEditor = afterDeletion.$(activeEditor);
      await remainingEditor.waitForDisplayed();
      await remainingEditor.$(".cm-line=Archive").waitForDisplayed();
      expect(await afterDeletion.$$('[role="tab"] .tab-label').map((tab) => tab.getText())).toEqual(
        ["Draft", "Archive"],
      );
      await expect(afterDeletion.$(selected)).toHaveText("Archive");
      await expect(afterDeletion.$('[role="alert"]')).not.toExist();
    } finally {
      app?.child.kill();
      await app?.exited;
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
