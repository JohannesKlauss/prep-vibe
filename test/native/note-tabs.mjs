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
import { launchFixture, selectLines } from "./webdriver-fixture.mjs";

async function commandClick(client, selector) {
  const link = client.$(selector);
  await link.waitForDisplayed();
  // The embedded driver does not propagate key modifiers to pointer actions.
  await client.execute((selector) => {
    const target = document.querySelector(selector);

    for (const type of ["mousedown", "click"]) {
      target.dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, metaKey: true }),
      );
    }
  }, selector);
}

export function registerNoteTabsSuite() {
  it("keeps background writes and conflict recovery attached to their own tab in WKWebView", async () => {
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

      await client.keys([Key.Command, "1"]);
      await expectActiveTab("Tab Draft");
      writeFileSync(origin, draftSource.replace("Origin", "External"));
      await selectLines("OriginA", 7, { client });
      await client.keys("C");
      await client.keys([Key.Command, "2"]);
      await expectActiveTab("Tab Gallery");
      await expect(client.$("dialog[open]")).not.toBeDisplayed();
      await client.keys([Key.Command, "1"]);
      const conflict = client.$("dialog[open]");
      await expect(conflict).toHaveText(expect.stringContaining("Tab Draft.md"));
      await expect(conflict).toHaveText(expect.stringContaining("OriginAC"));
      await client.$("button=Keep Prep Vibe Change").click();
      await client.waitUntil(
        () => readFileSync(origin, "utf8") === draftSource.replace("Origin", "OriginAC"),
      );

      await client.keys([Key.Command, "2"]);
      await expectActiveTab("Tab Gallery");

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
      await client.$("button=Read").click();
      await commandClick(client, ".note-reader [data-note-path]");
      await expect(conflict).toHaveText(expect.stringContaining("Review recovered changes"));
      await expect(conflict).toHaveText(expect.stringContaining("DestinationBD"));
      await expectActiveTab("Tab Draft");
      await client.$("button=Keep Prep Vibe Change").click();
      await expectActiveTab("Tab Gallery");
      expect(readFileSync(destination, "utf8")).toBe(
        gallerySource.replace("Destination", "DestinationBD"),
      );
    } finally {
      app?.child.kill();
      await app?.exited;
      chmodSync(rooms, 0o755);
      rmSync(fixture, { recursive: true, force: true });
    }
  });
}
